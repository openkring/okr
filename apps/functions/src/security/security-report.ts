// exportSecurityReport (spec 1.228 §6.3, §7.1, Plan E): the forensic report about one or more security events, as a ZIP
// in the private bucket. Operator only.
//
// Order: check the caller and the input, refuse unknown events, ask for a fresh sign-in (Plan F), set the legal hold on
// every event, and only then read.
// When a hold fails, nothing is read or written. The history of every event gets one `reportExported` entry with the
// hash of the ZIP, all in one transaction; when that fails, the file is deleted and the call fails.
//
// - The ZIP is for the operator only. storage-private.rules lets no client read `security-reports/`, and no other callable
//   signs a path given by a client. The link in the answer is made here, after the operator check, and is valid for 5 minutes.
// - The export is recorded as an activity without raising an event or counting towards the export rules (REPORT_FUNCTION).
// - Time: the 300 s of the call are divided into steps (UNTIL), each with a fixed end since the start. Holds, histories and
//   linked activities are needed: when their time is over the call fails. Activities, context and logs are then cut, and the
//   README names what is missing. After UNTIL.zip no upload starts. Both failures are `deadline-exceeded`.
// - Memory: rows and log entries are encoded one by one and counted in UTF-8 bytes; only the encoded form is kept, and it is
//   released once the files are made.
// - README.md names every user and network that was not read completely, every limit that was reached and every part that
//   failed. It calls the report complete only when there is none of them.
// - The file is deleted after one year by the nightly retention job.
// - Logs carry no uid, IP address, path or content.
import { isIP } from 'node:net';
import { getFirestore } from 'firebase-admin/firestore';
import type { DocumentSnapshot } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { HttpsError } from 'firebase-functions/v2/https';
import { SecurityEventCollection, SecurityLockCollection, SecurityLockDocId } from '@okr/shared-models';
import type { SecurityEventType } from '@okr/shared-models';
import { checkAppCheckToken, OPERATOR_TENANT_ID } from '@okr/shared-util-functions';
import { safeErrorCode } from '../_shared/error-code';
import { onSecureCall } from '../_shared/secure-call';
import { requireFreshSignIn } from '../_shared/step-up';
import { privateBucket } from '../_storage/private-bucket';
import { recordActivity } from './activity';
import { checkTime, within } from './deadline';
import { REPORT_FUNCTION } from './export-decision';
import { setLegalHolds } from './handle-event';
import { appendHistoryAt, chainHeadOf, readHistory } from './history';
import { linkedKeys } from './hold-activities';
import { readAdminLogs, readPlatformLogs } from './platform-logs';
import type { LogRead } from './platform-logs';
import { ActivityRows, MAX_ACTIVITIES, MAX_SUBJECTS, readLinked, readSubjects, subjectsOf } from './report-activities';
import { reportContext } from './report-context';
import { jsonArray, manifestOf, readmeOf, sha256, summaryOf } from './report-files';
import type { ActivityInfo, EventHistory, EventRow } from './report-files';
import { requireOperator } from './require-operator';
import { REPORT_PREFIX } from './retention';
import { originOf } from './server-export';
import { zurichStoreDateTimeToIso } from './session-signals';

const CF_NAME = REPORT_FUNCTION;
const REGION = 'europe-west6';
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_WINDOW_MS = 400 * DAY_MS;
const DEFAULT_LOOKBACK_MS = 7 * DAY_MS;
const LINK_VALID_MS = 5 * 60 * 1000;
const MAX_EVENTS = 20;
const MAX_GIVEN = 50;
const MAX_TRACES = 1000;
/** end of each step, ms since the start of the call; the rest of the 300 s is for the link, the histories and the cleanup */
export const UNTIL = { holds: 90_000, histories: 110_000, activities: 165_000, context: 185_000, adminLogs: 200_000, logs: 220_000, zip: 240_000, upload: 280_000 } as const;
/** every change of the infrastructure this long before and after an event of INFRA_TYPES is in the report */
const AROUND_MS = 60 * 60 * 1000;
const INFRA_TYPES: readonly SecurityEventType[] = ['ransomware', 'infraChange', 'credentialChanged'];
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

/** The given start, else the earliest start of a hold, at most 400 days before the end. */
function windowStart(req: ReportRequest, holdStarts: readonly string[]): { from: string; capped: boolean } {
  if (req.from) return { from: req.from, capped: false };
  const to = Date.parse(req.to);
  const wanted = Math.min(...holdStarts.map((s) => Date.parse(s)), to - DEFAULT_LOOKBACK_MS);
  const from = Math.max(wanted, to - MAX_WINDOW_MS);
  return { from: new Date(from).toISOString(), capped: from > wanted };
}

/** For each event that concerns the infrastructure: from one hour before its first to one hour after its last activity. */
function timesAround(events: readonly EventRow[], activities: readonly ActivityInfo[]): { from: string; to: string }[] {
  const at = new Map(activities.map((a) => [a.okey, Date.parse(a.at)]));
  return events.filter((e) => INFRA_TYPES.includes(e.type)).flatMap((e) => {
    const times = [...linkedKeys(e).map((k) => at.get(k) ?? NaN), Date.parse(zurichStoreDateTimeToIso(String(e.createdAt ?? '')))].filter((ms) => !Number.isNaN(ms));
    return times.length ? [{ from: new Date(Math.min(...times) - AROUND_MS).toISOString(), to: new Date(Math.max(...times) + AROUND_MS).toISOString() }] : [];
  });
}

/** Login addresses of the accounts, and the principals and login names that the events and their activities name. */
const addressesOf = (emails: readonly string[], rows: readonly { loginName: string; details?: { principal?: string } }[]): string[] =>
  [...new Set([...emails, ...rows.flatMap((r) => [r.loginName, r.details?.principal ?? ''])].filter((v) => typeof v === 'string' && v.includes('@')))];

/*-------------------------------- the ZIP --------------------------------*/

const json = (value: unknown): Buffer => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);

/** platform-logs.json: one log entry per line; the admin activity audit logs have their own list. */
function logsJson(from: string, to: string, platform: LogRead, admin: LogRead): Buffer {
  return Buffer.concat([
    Buffer.from(`{"from":${JSON.stringify(from)},"to":${JSON.stringify(to)},"searches":${JSON.stringify(platform.searches)},"entries":`), jsonArray(platform.entries),
    Buffer.from(`,"adminActivity":{"searches":${JSON.stringify(admin.searches)},"entries":`), jsonArray(admin.entries), Buffer.from('}}\n'),
  ]);
}

/** Reads everything and gives the files of the report. The holds are set already. */
async function buildFiles(req: ReportRequest, operator: string, holdStarts: readonly string[], startMs: number): Promise<Map<string, Buffer>> {
  const db = getFirestore();
  const needed = startMs + UNTIL.histories;
  const events = await within(needed, () => loadEvents(req.eventKeys));
  const window = windowStart(req, holdStarts);
  const histories: EventHistory[] = [];
  for (const { okey } of events) histories.push({ eventKey: okey, ...(await within(needed, () => readHistory(db.collection(SecurityEventCollection).doc(okey)))) });
  const lockHistory = await within(needed, () => readHistory(db.collection(SecurityLockCollection).doc(SecurityLockDocId), { headOnOwner: false }));

  const rows = new ActivityRows();
  const gone = await readLinked(events, rows, needed);
  const linkedFull = rows.full !== undefined;
  const linked = rows.infos();
  const subjects = subjectsOf(req, events, linked);
  const { states, outOfTime } = await readSubjects(subjects, window.from, req.to, rows, startMs + UNTIL.activities);
  const full = rows.full;
  const { infos: activities, json: activityJson, csv: activityCsv } = rows.take();

  const uids = subjects.uids.slice(0, MAX_SUBJECTS);
  const ips = subjects.ips.slice(0, MAX_SUBJECTS);
  const context = await reportContext(uids, events.flatMap((e) => (Array.isArray(e.tenants) ? e.tenants : [])), startMs + UNTIL.context);
  const admin = await readAdminLogs({
    emails: addressesOf(context.emails, [...events, ...linked]), ips, from: window.from, to: req.to, around: timesAround(events, activities), untilMs: startMs + UNTIL.adminLogs,
  });
  const traces = [...new Set(activities.map((a) => a.traceId).filter(Boolean).reverse())]; // the newest first: the logs go back 30 days only
  const platform = await readPlatformLogs({ uids, ips, traceIds: traces.slice(0, MAX_TRACES), from: window.from, to: req.to, untilMs: startMs + UNTIL.logs });

  const gaps = [
    ...(window.capped ? ['Der Zeitraum wurde auf 400 Tage begrenzt.'] : []),
    ...(gone ? [`Verknüpfte Aktivitäten, die es nicht mehr gibt: ${gone}.`] : []),
    ...(linkedFull ? ['Die Obergrenze für die Datenmenge der Aktivitäten wurde schon bei den verknüpften erreicht. Ein Teil von ihnen fehlt.'] : []),
    ...(subjects.uids.length > MAX_SUBJECTS ? [`Nur die ersten ${MAX_SUBJECTS} Konten wurden gelesen, auch für context.json und platform-logs.json.`] : []),
    ...(subjects.ips.length > MAX_SUBJECTS ? [`Nur die ersten ${MAX_SUBJECTS} Netzwerkadressen wurden gelesen, auch für platform-logs.json.`] : []),
    ...(full === 'count' ? [`Die Obergrenze von ${MAX_ACTIVITIES / 1000} 000 Aktivitäten wurde erreicht.`] : []),
    ...(full === 'size' ? ['Die Obergrenze für die Datenmenge der Aktivitäten wurde erreicht.'] : []),
    ...(outOfTime ? ['Die Zeit zum Lesen der Aktivitäten lief ab.'] : []),
    ...(traces.length > MAX_TRACES ? [`Die Plattform-Protokolle wurden nur nach den neusten ${MAX_TRACES} Kennungen (traceId) durchsucht.`] : []),
    ...context.gaps.map((g) => `context.json, ${g}`),
  ];
  const files = new Map<string, Buffer>([
    ['README.md', Buffer.from(readmeOf({
      eventKeys: req.eventKeys, operator, generatedAt: new Date().toISOString(), from: window.from, to: req.to, subjects: states, activities,
      platform: platform.searches, admin: admin.searches, gaps,
    }))],
    ['summary.md', Buffer.from(summaryOf({ events, histories, lockHistory, activities, uids: subjects.uids }))],
    ['events.json', json(events)],
    ['history.json', json({
      events: histories.map(({ eventKey, check, head, entries }) => ({ eventKey, check, historyCount: head.count, historyHash: head.hash, entries })),
      lock: { check: lockHistory.check, entries: lockHistory.entries },
    })],
    ['activity.json', activityJson],
    ['activity.csv', activityCsv],
    ['context.json', json(context.data)],
    ['platform-logs.json', logsJson(window.from, req.to, platform, admin)],
  ]);
  files.set('manifest.sha256', Buffer.from(manifestOf(files)));
  return files;
}

/** Empties `files`. */
async function zipOf(files: Map<string, Buffer>): Promise<Buffer> {
  const { default: JSZip } = await import('jszip'); // only this function needs it: not part of the cold start
  const zip = new JSZip();
  for (const [name, data] of files) zip.file(name, data);
  files.clear();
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

/**
 * Uploads the ZIP, makes the link and writes the histories. Whatever fails, the file is deleted. An upload given up for lack
 * of time can still arrive after that: no history names such a file, and the nightly retention deletes it with the others.
 */
async function store(zip: Buffer, req: ReportRequest, operator: string, untilMs: number): Promise<ExportSecurityReportResponse> {
  const hash = sha256(zip);
  const name = `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}_${hash.slice(0, 16)}.zip`;
  const path = `${REPORT_PREFIX}${name}`;
  const file = privateBucket().file(path);
  try {
    await within(untilMs, () => file.save(zip, {
      contentType: 'application/zip', resumable: false, metadata: { cacheControl: 'private, no-store' }, preconditionOpts: { ifGenerationMatch: 0 },
    }));
    const expires = Date.now() + LINK_VALID_MS;
    const [downloadUrl] = await file.getSignedUrl({ version: 'v4', action: 'read', expires, responseDisposition: `attachment; filename="forensik-bericht_${name}"` });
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
  await requireFreshSignIn(request, CF_NAME);
  let step = 'hold';
  try {
    const { starts } = await setLegalHolds(req.eventKeys, operator, start + UNTIL.holds);
    step = 'read';
    const files = await buildFiles(req, operator, starts, start);
    step = 'zip';
    const zip = await zipOf(files);
    checkTime(start + UNTIL.zip);
    step = 'store';
    const res = await store(zip, req, operator, start + UNTIL.upload);
    await recordActivity({
      type: 'export', tenants: [OPERATOR_TENANT_ID], uid: operator, ...originOf(request.rawRequest), functionName: CF_NAME, target: res.path,
      details: { kind: 'zip', feature: 'security', pii: 'true' },
    }).catch((error: unknown) => logger.warn(`${CF_NAME}: the export was not recorded as an activity`, { errorCode: safeErrorCode(error) }));
    logger.info(`${CF_NAME}: ${req.eventKeys.length} events, ${res.sizeBytes} bytes`);
    return res;
  } catch (error) {
    const errorCode = safeErrorCode(error);
    logger.error(`${CF_NAME}: failed at step ${step}`, { errorCode });
    if (errorCode === 'deadline-exceeded') throw new HttpsError(errorCode, 'the report took too long');
    throw new HttpsError('internal', 'the report could not be created');
  }
});
