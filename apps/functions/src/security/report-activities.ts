// The activities of the forensic report (spec 1.228 §6.3), read within a limit of number, bytes and time.
//
// - A row is encoded when it is read. Only its two encoded forms and a few fields are kept, never the document, so the
//   limit in bytes is also what the rows take in memory.
// - Users and networks share what is left of the limit: in every round each gets one page and an equal part. So every one
//   is read at least once before another gets more, and a noisy network cannot use up the limit of the others.
// - For each user and network the report knows whether it was read completely, from which time on, or not at all.
import { isIP } from 'node:net';
import { getFirestore } from 'firebase-admin/firestore';
import type { DocumentSnapshot, Query } from 'firebase-admin/firestore';
import { SecurityActivityCollection } from '@okr/shared-models';
import type { SecurityActivityModel } from '@okr/shared-models';
import { chunk } from '@okr/shared-util-functions';
import { DeadlineError, within } from './deadline';
import { linkedKeys } from './hold-activities';
import { CSV_HEADER, csvRow, jsonArray } from './report-files';
import type { ActivityInfo, EventRow, SubjectState } from './report-files';

/** users and networks whose activities are read, of each kind; a distributed attack can name thousands */
export const MAX_SUBJECTS = 200;
export const MAX_ACTIVITIES = 20_000;
/** UTF-8 bytes of the rows, as JSON and as CSV together */
export const MAX_ACTIVITY_BYTES = 50_000_000;
const PAGE_SIZE = 500;
const PARALLEL = 10;
const TYPICAL_ROW_BYTES = 2500;
const DOC_ID = /^[A-Za-z0-9_-]{1,128}$/;

interface Row { info: ActivityInfo; json: Buffer; csv: Buffer }

/** Collects activities, each once, until one of the limits is reached (`full`). */
export class ActivityRows {
  public full: 'count' | 'size' | undefined;
  public bytes = 0;
  private readonly rows = new Map<string, Row>();

  public get size(): number { return this.rows.size; }

  /** False when the activity did not fit any more; then none does. */
  public add(snap: DocumentSnapshot): boolean {
    if (this.rows.has(snap.id)) return true;
    if (this.full) return false;
    if (this.rows.size >= MAX_ACTIVITIES) { this.full = 'count'; return false; }
    const row = { ...snap.data(), okey: snap.id } as SecurityActivityModel;
    const json = Buffer.from(JSON.stringify(row));
    const csv = Buffer.from(csvRow(row));
    if (this.bytes + json.length + csv.length > MAX_ACTIVITY_BYTES) { this.full = 'size'; return false; }
    this.bytes += json.length + csv.length;
    const text = (v: unknown): string => (typeof v === 'string' ? v : '');
    this.rows.set(snap.id, {
      info: {
        okey: snap.id, at: text(row.at), uid: text(row.uid), ip: text(row.ip), loginName: text(row.loginName), impersonatedBy: text(row.impersonatedBy),
        traceId: text(row.traceId), details: { principal: text(row.details?.['principal']) }, hold: row.hold === true,
      },
      json, csv,
    });
    return true;
  }

  public infos(): ActivityInfo[] { return [...this.rows.values()].map((r) => r.info); }

  /** The two files and the fields for the other ones, oldest first. The rows are released. */
  public take(): { infos: ActivityInfo[]; json: Buffer; csv: Buffer } {
    const rows = [...this.rows.values()].sort(({ info: a }, { info: b }) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.okey < b.okey ? -1 : 1));
    this.rows.clear();
    return {
      infos: rows.map((r) => r.info),
      json: jsonArray(rows.map((r) => r.json)),
      csv: Buffer.concat([Buffer.from(CSV_HEADER), ...rows.map((r) => r.csv)]),
    };
  }
}

/** The activities linked to the events, whatever their age. Gives how many of them no longer exist. */
export async function readLinked(events: readonly EventRow[], into: ActivityRows, untilMs: number): Promise<number> {
  const db = getFirestore();
  let gone = 0;
  for (const part of chunk([...new Set(events.flatMap(linkedKeys))], PAGE_SIZE)) {
    for (const snap of await within(untilMs, () => db.getAll(...part.map((k) => db.collection(SecurityActivityCollection).doc(k))))) {
      if (snap.exists) into.add(snap);
      else gone++;
    }
  }
  return gone;
}

export interface Subjects { uids: string[]; ips: string[] }

/** The users and networks of the request, the events and the linked activities, in this order. */
export function subjectsOf(given: Subjects, events: readonly EventRow[], linked: readonly ActivityInfo[]): Subjects {
  const uids = new Set(given.uids);
  const ips = new Set(given.ips);
  for (const row of [...events, ...linked]) {
    for (const uid of [row.uid, 'impersonatedBy' in row ? row.impersonatedBy : '']) if (typeof uid === 'string' && DOC_ID.test(uid)) uids.add(uid);
    if (typeof row.ip === 'string' && isIP(row.ip)) ips.add(row.ip); // never 'unknown': it would match everybody's
  }
  return { uids: [...uids], ips: [...ips] };
}

interface OpenRead { state: SubjectState; query: Query; last?: DocumentSnapshot }

/**
 * The activities of the first MAX_SUBJECTS users and networks in the window, newest first. Gives the state of every
 * subject, also of those above that number, and whether the time ran out.
 */
export async function readSubjects(s: Subjects, from: string, to: string, into: ActivityRows, untilMs: number): Promise<{ states: SubjectState[]; outOfTime: boolean }> {
  const col = getFirestore().collection(SecurityActivityCollection);
  const all = [...s.uids.map((id) => ({ field: 'uid' as const, id })), ...s.ips.map((id) => ({ field: 'ip' as const, id }))];
  const states = all.map((subject): SubjectState => ({ ...subject, read: 'none' }));
  let open = [...states.slice(0, s.uids.length).slice(0, MAX_SUBJECTS), ...states.slice(s.uids.length).slice(0, MAX_SUBJECTS)]
    .map((state): OpenRead => ({ state, query: col.where(state.field, '==', state.id).where('at', '>=', from).where('at', '<=', to).orderBy('at', 'desc') }));

  while (open.length && !into.full) {
    const share = (MAX_ACTIVITY_BYTES - into.bytes) / open.length;
    const rowBytes = into.size ? into.bytes / into.size : TYPICAL_ROW_BYTES;
    // no more than fits into the share: PARALLEL pages are in memory at the same time
    const pageSize = Math.max(1, Math.min(PAGE_SIZE, Math.floor((MAX_ACTIVITIES - into.size) / open.length), Math.ceil(share / rowBytes)));
    const more: OpenRead[] = [];
    for (const part of chunk(open, PARALLEL)) {
      let snaps;
      try {
        snaps = await within(untilMs, () => Promise.all(part.map((p) => (p.last ? p.query.startAfter(p.last) : p.query).limit(pageSize).get())));
      } catch (error) {
        if (error instanceof DeadlineError) return { states, outOfTime: true };
        throw error;
      }
      for (const [i, snap] of snaps.entries()) {
        if (!takePage(part[i], snap.docs, into, share)) more.push(part[i]);
        else if (snap.size === pageSize) more.push(part[i]);
        else part[i].state.read = 'all';
      }
    }
    open = more;
  }
  return { states, outOfTime: false };
}

/** Adds the rows of one page until the subject has used its share of the bytes, but at least one. True when all were added. */
function takePage(p: OpenRead, docs: readonly DocumentSnapshot[], into: ActivityRows, share: number): boolean {
  const start = into.bytes;
  for (const [i, doc] of docs.entries()) {
    if ((i > 0 && into.bytes - start >= share) || !into.add(doc)) return false;
    p.last = doc;
    Object.assign(p.state, { read: 'since', since: String(doc.get('at') ?? '') });
  }
  return true;
}
