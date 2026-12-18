// exportSecurityReport (spec 1.228 §6.3, §7.1, Plan E): the forensic report about one or more security events, as a ZIP
// in the private bucket. Operator only.
//
// Order: check the caller and the input, refuse unknown events, set the legal hold on every event, and only then read.
// When a hold fails, nothing is read or written. The history of every event gets one `reportExported` entry with the
// hash of the ZIP, all in one transaction; when that fails, the file is deleted and the call fails.
//
// - The ZIP is for the operator only. storage-private.rules lets no client read `security-reports/`, and no other callable
//   signs a path given by a client. The link in the answer is made here, after the operator check, and is valid for 5 minutes.
// - The export is recorded as an activity without raising an event or counting towards the export rules (REPORT_FUNCTION).
// - Every read has a limit (count, size, time), so the report fits into 1 GiB and 300 s; README.md names a limit that was reached.
// - Logs carry no uid, IP address, path or content.
import { isIP } from 'node:net';
import { getFirestore } from 'firebase-admin/firestore';
import type { DocumentSnapshot, Query } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { HttpsError } from 'firebase-functions/v2/https';
import { SecurityActivityCollection, SecurityEventCollection, SecurityLockCollection, SecurityLockDocId } from '@okr/shared-models';
import type { SecurityActivityModel } from '@okr/shared-models';
import { chunk, checkAppCheckToken, OPERATOR_TENANT_ID } from '@okr/shared-util-functions';
import { safeErrorCode } from '../_shared/error-code';
import { onSecureCall } from '../_shared/secure-call';
import { privateBucket } from '../_storage/private-bucket';
import { recordActivity } from './activity';
import { REPORT_FUNCTION } from './export-decision';
import { holdFrom, setLegalHold } from './handle-event';
import { appendHistoryAt, chainHeadOf, readHistory } from './history';
import { readPlatformLogs } from './platform-logs';
import { reportContext } from './report-context';
import { activityCsv, manifestOf, readmeOf, sha256, summaryOf } from './report-files';
import type { EventHistory, EventRow } from './report-files';
import { requireOperator } from './require-operator';
import { originOf } from './server-export';

const CF_NAME = REPORT_FUNCTION;
const REGION = 'europe-west6';
const PREFIX = 'security-reports/';
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_WINDOW_MS = 400 * DAY_MS;
const DEFAULT_LOOKBACK_MS = 7 * DAY_MS;
const LINK_VALID_MS = 5 * 60 * 1000;
const MAX_EVENTS = 20;
const MAX_GIVEN = 50;
/** users and networks whose activities are read; a distributed attack can name thousands */
const MAX_SUBJECTS = 200;
const MAX_TRACES = 1000;
const MAX_ACTIVITIES = 20_000;
/** characters of JSON kept in memory */
const MAX_ACTIVITY_CHARS = 40_000_000;
const PAGE_SIZE = 500;
const PARALLEL = 10;
/** after this time since the start of the call no further activities are read */
const ACTIVITIES_UNTIL_MS = 150_000;
/** the platform logs end by this time since the start, the rest of the 300 s is for the ZIP and the upload */
const LOGS_UNTIL_MS = 220_000;
const LOGS_MAX_MS = 60_000;
const LOGS_MIN_MS = 5_000;
const DOC_ID = /^[A-Za-z0-9_-]{1,128}$/;
const ISO_UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?Z$/;

export interface ExportSecurityReportRequest {
  /** 1 to 20 */
  eventKeys: string[];
  /** ISO 8601 UTC; default: 7 days before the first linked activity */
  from?: string;
  /** ISO 8601 UTC; default: now. The window is at most 400 days long. */
  to?: string;
  /** further users and networks to include, at most 50 each */
  uids?: string[];
  ips?: string[];
}

export interface ExportSecurityReportResponse {
  /** object in the private bucket */
  path: string;
  /** of the ZIP */
  sha256: string;
  sizeBytes: number;
  /** signed link that downloads the ZIP */
  downloadUrl: string;
  /** ISO 8601 UTC, end of the link's validity */
  expiresAt: string;
}

/*-------------------------------- input --------------------------------*/

const invalid = (message: string): HttpsError => new HttpsError('invalid-argument', message);

function listOf(raw: unknown, name: string, max: number, isValid: (v: string) => boolean): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > max) throw invalid(`${name} must be a list of at most ${max}`);
  if (!raw.every((v): v is string => typeof v === 'string' && isValid(v))) throw invalid(`${name} has an invalid entry`);
  return [...new Set(raw)];
}

function isoOf(raw: unknown, name: string): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const ms = typeof raw === 'string' && ISO_UTC.test(raw) ? Date.parse(raw) : NaN;
  // Date.parse turns February 30 into March 2
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 16) !== String(raw).slice(0, 16)) throw invalid(`${name} must be an ISO 8601 time in UTC`);
  return new Date(ms).toISOString();
}

interface ReportRequest { eventKeys: string[]; from?: string; to: string; uids: string[]; ips: string[] }

function parseRequest(raw: unknown, now: Date): ReportRequest {
  const d = (raw ?? {}) as Record<string, unknown>;
  const eventKeys = listOf(d['eventKeys'], 'eventKeys', MAX_EVENTS, (v) => DOC_ID.test(v));
  if (!eventKeys.length) throw invalid('eventKeys is required');
  const uids = listOf(d['uids'], 'uids', MAX_GIVEN, (v) => DOC_ID.test(v));
  const ips = listOf(d['ips'], 'ips', MAX_GIVEN, (v) => isIP(v) > 0);
  const from = isoOf(d['from'], 'from');
  const wantedTo = isoOf(d['to'], 'to');
  const nowIso = now.toISOString();
  const to = wantedTo && wantedTo < nowIso ? wantedTo : nowIso;
  if (from && from >= to) throw invalid('from must be before to and not in the future');
  if (from && Date.parse(to) - Date.parse(from) > MAX_WINDOW_MS) throw invalid('the window is longer than 400 days');
  return { eventKeys, ...(from ? { from } : {}), to, uids, ips };
}

/*-------------------------------- reading --------------------------------*/

const rowOf = <T>(snap: DocumentSnapshot): T => ({ ...snap.data(), okey: snap.id }) as T;

async function loadEvents(eventKeys: readonly string[]): Promise<EventRow[]> {
  const db = getFirestore();
  const snaps = await db.getAll(...eventKeys.map((k) => db.collection(SecurityEventCollection).doc(k)));
  if (snaps.some((s) => !s.exists)) throw new HttpsError('not-found', 'security event not found');
  return snaps.map((s) => rowOf<EventRow>(s));
}

/** Collects activities, each once, until one of the limits is reached (`full`). */
class ActivityRows {
  public readonly rows = new Map<string, SecurityActivityModel>();
  public full: 'count' | 'size' | undefined;
  private chars = 0;

  public add(snap: DocumentSnapshot): void {
    if (this.full || this.rows.has(snap.id)) return;
    if (this.rows.size >= MAX_ACTIVITIES) { this.full = 'count'; return; }
    const row = rowOf<SecurityActivityModel>(snap);
    this.chars += JSON.stringify(row).length;
    if (this.chars > MAX_ACTIVITY_CHARS) { this.full = 'size'; return; }
    this.rows.set(snap.id, row);
  }
}

async function readLinked(events: readonly EventRow[], into: ActivityRows): Promise<void> {
  const db = getFirestore();
  const keys = [...new Set(events.flatMap((e) => (Array.isArray(e.activityKeys) ? e.activityKeys : [])))].filter((k) => typeof k === 'string' && DOC_ID.test(k));
  for (const part of chunk(keys, PAGE_SIZE)) {
    for (const snap of await db.getAll(...part.map((k) => db.collection(SecurityActivityCollection).doc(k)))) if (snap.exists) into.add(snap);
  }
}

interface Subjects { uids: string[]; ips: string[]; capped: boolean }

/** The users and networks of the request, the events and the linked activities, in this order. */
function subjectsOf(req: ReportRequest, events: readonly EventRow[], linked: Iterable<SecurityActivityModel>): Subjects {
  const uids = new Set(req.uids);
  const ips = new Set(req.ips);
  for (const row of [...events, ...linked]) {
    for (const uid of [row.uid, 'impersonatedBy' in row ? row.impersonatedBy : '']) if (typeof uid === 'string' && DOC_ID.test(uid)) uids.add(uid);
    if (typeof row.ip === 'string' && isIP(row.ip)) ips.add(row.ip); // never 'unknown': it would match everybody's
  }
  return { uids: [...uids].slice(0, MAX_SUBJECTS), ips: [...ips].slice(0, MAX_SUBJECTS), capped: uids.size > MAX_SUBJECTS || ips.size > MAX_SUBJECTS };
}

/**
 * The activities of all subjects in the window, newest first, one page per subject and round: a noisy network cannot
 * use up the limit before the others had their turn. True when the time ran out.
 */
async function readActivities(s: Subjects, from: string, to: string, into: ActivityRows, deadlineMs: number): Promise<boolean> {
  const col = getFirestore().collection(SecurityActivityCollection);
  const base = [...s.uids.map((uid) => col.where('uid', '==', uid)), ...s.ips.map((ip) => col.where('ip', '==', ip))]
    .map((q) => q.where('at', '>=', from).where('at', '<=', to).orderBy('at', 'desc').limit(PAGE_SIZE));
  let open: { query: Query; next: Query }[] = base.map((query) => ({ query, next: query }));
  while (open.length) {
    const more: typeof open = [];
    for (const part of chunk(open, PARALLEL)) {
      if (into.full) return false;
      if (Date.now() > deadlineMs) return true;
      const snaps = await Promise.all(part.map((p) => p.next.get()));
      for (const [i, snap] of snaps.entries()) {
        snap.docs.forEach((d) => into.add(d));
        if (snap.size === PAGE_SIZE) more.push({ query: part[i].query, next: part[i].query.startAfter(snap.docs[snap.size - 1]) });
      }
    }
    open = more;
  }
  return false;
}

/** The given start, else 7 days before the first linked activity, at most 400 days before the end. */
async function windowStart(req: ReportRequest, events: readonly EventRow[]): Promise<{ from: string; capped: boolean }> {
  if (req.from) return { from: req.from, capped: false };
  const starts = await Promise.all(events.map((e) => holdFrom(e)));
  const to = Date.parse(req.to);
  const wanted = Math.min(...starts.map((s) => Date.parse(s)), to - DEFAULT_LOOKBACK_MS);
  const from = Math.max(wanted, to - MAX_WINDOW_MS);
  return { from: new Date(from).toISOString(), capped: from > wanted };
}

/*-------------------------------- the ZIP --------------------------------*/

/** One array element per line: readable, and small enough for 20 000 of them. */
const jsonLines = (rows: readonly unknown[]): Buffer => Buffer.from(rows.length ? `[\n${rows.map((r) => JSON.stringify(r)).join(',\n')}\n]\n` : '[]\n');
const json = (value: unknown): Buffer => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);

/** Reads everything and gives the files of the report. The holds are set already. */
async function buildFiles(req: ReportRequest, operator: string, startMs: number): Promise<Map<string, Buffer>> {
  const db = getFirestore();
  const events = await loadEvents(req.eventKeys);
  const window = await windowStart(req, events);
  const found = new ActivityRows();
  await readLinked(events, found);
  const subjects = subjectsOf(req, events, found.rows.values());
  const outOfTime = await readActivities(subjects, window.from, req.to, found, startMs + ACTIVITIES_UNTIL_MS);
  const activities = [...found.rows.values()].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.okey < b.okey ? -1 : 1));
  const traces = [...new Set(activities.map((a) => a.traceId).filter(Boolean))];

  const histories: EventHistory[] = [];
  for (const { okey } of events) histories.push({ eventKey: okey, ...(await readHistory(db.collection(SecurityEventCollection).doc(okey))) });
  const lockHistory = await readHistory(db.collection(SecurityLockCollection).doc(SecurityLockDocId), { headOnOwner: false });
  const context = await reportContext(subjects.uids, events.flatMap((e) => (Array.isArray(e.tenants) ? e.tenants : [])));
  const logs = await readPlatformLogs({
    uids: subjects.uids, ips: subjects.ips, traceIds: traces.slice(0, MAX_TRACES), from: window.from, to: req.to,
    timeoutMs: Math.max(LOGS_MIN_MS, Math.min(LOGS_MAX_MS, startMs + LOGS_UNTIL_MS - Date.now())),
  });

  const limits = [
    ...(window.capped ? ['Der Zeitraum wurde auf 400 Tage begrenzt.'] : []),
    ...(subjects.capped ? [`Es wurden nur ${MAX_SUBJECTS} Konten und ${MAX_SUBJECTS} Netzwerkadressen berücksichtigt.`] : []),
    ...(found.full === 'count' ? ['Die Obergrenze von 20 000 Aktivitäten wurde erreicht. Ältere fehlen.'] : []),
    ...(found.full === 'size' ? ['Die Obergrenze für die Datenmenge der Aktivitäten wurde erreicht. Ältere fehlen.'] : []),
    ...(outOfTime ? ['Die Zeit zum Lesen der Aktivitäten lief ab. Ältere fehlen.'] : []),
    ...(traces.length > MAX_TRACES ? [`Die Plattform-Protokolle wurden nur nach ${MAX_TRACES} Kennungen (traceId) durchsucht.`] : []),
    ...(logs.truncated && !logs.error ? ['Die Obergrenze der Plattform-Protokolle (5000 Einträge oder Datenmenge) wurde erreicht. Weitere fehlen.'] : []),
  ];
  const files = new Map<string, Buffer>([
    ['README.md', Buffer.from(readmeOf({
      eventKeys: req.eventKeys, operator, generatedAt: new Date().toISOString(), from: window.from, to: req.to, uids: subjects.uids, ips: subjects.ips,
      activities: activities.length, logEntries: logs.entries.length, limits, ...(logs.error ? { logError: logs.error } : {}),
    }))],
    ['summary.md', Buffer.from(summaryOf({ events, histories, lockHistory, activities, uids: subjects.uids }))],
    ['events.json', json(events)],
    ['history.json', json({
      events: histories.map(({ eventKey, check, head, entries }) => ({ eventKey, check, historyCount: head.count, historyHash: head.hash, entries })),
      lock: { check: lockHistory.check, entries: lockHistory.entries },
    })],
    ['activity.json', jsonLines(activities)],
    ['activity.csv', Buffer.from(activityCsv(activities))],
    ['context.json', json(context)],
    ['platform-logs.json', json({ from: window.from, to: req.to, ...logs })],
  ]);
  files.set('manifest.sha256', Buffer.from(manifestOf(files)));
  return files;
}

async function zipOf(files: ReadonlyMap<string, Buffer>): Promise<Buffer> {
  const { default: JSZip } = await import('jszip'); // only this function needs it: not part of the cold start
  const zip = new JSZip();
  for (const [name, data] of files) zip.file(name, data);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/*-------------------------------- storing --------------------------------*/

/** One entry in the history of every event, or none at all. */
async function recordInHistories(eventKeys: readonly string[], operator: string, details: Record<string, string>): Promise<void> {
  const db = getFirestore();
  await db.runTransaction(async (tx) => {
    const snaps: DocumentSnapshot[] = [];
    for (const k of eventKeys) snaps.push(await tx.get(db.collection(SecurityEventCollection).doc(k)));
    for (const snap of snaps) {
      if (!snap.exists) throw Object.assign(new Error('event gone'), { code: 'eventGone' });
      tx.update(snap.ref, { ...appendHistoryAt(tx, snap.ref, chainHeadOf(snap), { by: operator, kind: 'reportExported', text: 'Forensik-Bericht exportiert', details }) });
    }
  });
}

/** Uploads the ZIP, makes the link and writes the histories. Whatever fails, no file stays behind. */
async function store(zip: Buffer, req: ReportRequest, operator: string): Promise<ExportSecurityReportResponse> {
  const hash = sha256(zip);
  const name = `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}_${hash.slice(0, 16)}.zip`;
  const path = `${PREFIX}${name}`;
  const file = privateBucket().file(path);
  try {
    await file.save(zip, { contentType: 'application/zip', resumable: false, metadata: { cacheControl: 'private, no-store' }, preconditionOpts: { ifGenerationMatch: 0 } });
    const expires = Date.now() + LINK_VALID_MS;
    const [downloadUrl] = await file.getSignedUrl({ action: 'read', expires, responseDisposition: `attachment; filename="forensik-bericht_${name}"` });
    await recordInHistories(req.eventKeys, operator, { sha256: hash, path, sizeBytes: String(zip.length) });
    return { path, sha256: hash, sizeBytes: zip.length, downloadUrl, expiresAt: new Date(expires).toISOString() };
  } catch (error) {
    // also after a failed upload: its answer can get lost after the file was written. The name holds the hash of the content,
    // which has the time of the report in milliseconds, so it is never the file of another report.
    await file.delete({ ignoreNotFound: true }).catch((e: unknown) => logger.error(`${CF_NAME}: the file of a failed report was not deleted`, { errorCode: safeErrorCode(e) }));
    throw error;
  }
}

/** exportSecurityReport callable, operator only. One report at a time per instance: each may need most of the memory. */
export const exportSecurityReport = onSecureCall(CF_NAME, {
  region: REGION, enforceAppCheck: true, cors: true, memory: '1GiB', timeoutSeconds: 300, concurrency: 1, maxInstances: 2,
}, async (request): Promise<ExportSecurityReportResponse> => {
  const start = Date.now();
  checkAppCheckToken(request, CF_NAME);
  const operator = await requireOperator(request.auth?.uid, CF_NAME);
  const req = parseRequest(request.data, new Date(start));
  await loadEvents(req.eventKeys); // refuses an unknown event before any hold is set
  let step = 'hold';
  try {
    for (const eventKey of req.eventKeys) await setLegalHold(eventKey, operator);
    step = 'read';
    const files = await buildFiles(req, operator, start);
    step = 'zip';
    const zip = await zipOf(files);
    step = 'store';
    const res = await store(zip, req, operator);
    await recordActivity({
      type: 'export', tenants: [OPERATOR_TENANT_ID], uid: operator, ...originOf(request.rawRequest), functionName: CF_NAME, target: res.path,
      details: { kind: 'zip', feature: 'security', pii: 'true' },
    }).catch((error: unknown) => logger.warn(`${CF_NAME}: the export was not recorded as an activity`, { errorCode: safeErrorCode(error) }));
    logger.info(`${CF_NAME}: ${req.eventKeys.length} events, ${res.sizeBytes} bytes`);
    return res;
  } catch (error) {
    logger.error(`${CF_NAME}: failed at step ${step}`, { errorCode: safeErrorCode(error) });
    throw new HttpsError('internal', 'the report could not be created');
  }
});
