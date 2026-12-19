// Mass deletes, mass overwrites, encrypted content and decoy documents per writer (spec 1.228 §4.9, Plan E: W1, W2,
// W3, W9). `recordWrite` judges one write of a high-value collection; audit-triggers.ts calls it.
//
// - One counter doc per writer and day (UTC), `security-counters/wipe_<hash16(writer)>_<yyyyMMdd>`, with the numbers of each
//   10-minute bucket (`buckets.<yyyyMMddHHm>.deletes`, `.overwrites`, `.encrypted`; no uid or email). The bucket comes
//   from the time of the write. One write and one read give the bucket, the one before and the day.
// - A wipe is many parallel runs on that doc. An atomic increment loses none of them, a transaction would; the read
//   after it sees at least this write, so the run that reads the threshold or more raises.
// - A finding raises at the threshold and at each doubling of the count. From half the threshold on, the bucket before
//   is added, unless it raised itself: a wipe across the edge of two buckets, or one just below the threshold, is seen.
// - Slower wipes: WIPE_DAY_DELETES deletes of one writer on one day raise W1 without the lock. Below that nothing raises:
//   the hourly project baseline (baselines.ts) counts real deletes only, not archives or removed tenants.
// - The claim doc
//   `wipeClaim_<rule>_<hash16(writer)>_<bucket>_<step>` lets one of the parallel runs through; it is withdrawn when the
//   raise fails for good, so the next write tries again. When none comes, the activity keeps `details.raiseFailed` and
//   `details.autoLock` for a later sweep.
// - A redelivered event counts twice (at least once delivery, rare): knowing it would cost one more doc per write.
// - Our own functions are not counted. A writer that may be one of them (own account unknown, a service account
//   without an email, or an auth type that names no end user for sure: 'unknown', or 'user' without an email) is counted, but never locks. A decoy doc raises for every writer.
// - Never throws. Activities and events carry the collection, the count and the writer, never a document's content.
import { randomUUID } from 'node:crypto';
import { FieldValue, getFirestore, Timestamp } from 'firebase-admin/firestore';
import type { DocumentData } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { looksEncrypted, RANSOMWARE_RULE_SCORES, WIPE_DAY_DELETES, WIPE_THRESHOLDS } from '@okr/security-event-util';
import type { RansomwareRuleId } from '@okr/security-event-util';
import { SecurityCountersCollection } from '@okr/shared-models';
import { safeErrorCode } from '../_shared/error-code';
import { recordActivity } from './activity';
import { withinBudget } from './activity-check';
import { canariesOf } from './canaries';
import { hash16 } from './counters';
import { windowStateAt } from './deploy-window';
import { utcHourOf } from './events';
import { AUDIT_BUDGET_MS, AUDIT_MARK_RESERVE_MS, AUDIT_WINDOW_READ_MS, COUNTER_TTL_MS, MAX_ID } from './limits';
import { raiseSurely } from './raise-surely';
import { isServiceAccount, runtimeAccountOf } from './runtime-account';
import { writerOf } from './writer';

const CF_NAME = 'wipeCheck';
/** gRPC code of a Firestore `create` on an existing document */
const ALREADY_EXISTS = 6;
/** W3 compares fewer changed string fields than this (a write with more counts as encrypted), and this many characters of each */
export const MAX_COMPARED_FIELDS = 100;
export const MAX_COMPARED_CHARS = 4096;

export interface WriteChange {
  collection: string;
  docId: string;
  before: DocumentData | undefined;
  after: DocumentData | undefined;
  authType: string;
  authId: string | undefined;
  /** the time of the write (the event's), not of its processing */
  at: Date;
}

export type WipeCounts = Record<'deletes' | 'overwrites' | 'encrypted', number>;

const tenantsOf = (d: DocumentData): unknown[] => (Array.isArray(d['tenants']) ? d['tenants'] : []);

/**
 * What a write counts as. A delete: the doc is gone, newly archived, or lost a tenant (how a shared doc is deleted
 * for one of them). Any other update is an overwrite, a create nothing. Either update can also be encrypted content. Pure.
 */
export function countsOf(before: DocumentData | undefined, after: DocumentData | undefined): WipeCounts {
  if (!before) return { deletes: 0, overwrites: 0, encrypted: 0 };
  if (!after) return { deletes: 1, overwrites: 0, encrypted: 0 };
  const left = tenantsOf(after);
  const deleted = (after['isArchived'] === true && before['isArchived'] !== true) || tenantsOf(before).some((t) => !left.includes(t));
  return { deletes: deleted ? 1 : 0, overwrites: deleted ? 0 : 1, encrypted: turnedEncrypted(before, after) ? 1 : 0 };
}

const isNested = (v: unknown): v is Record<string, unknown> =>
  Array.isArray(v) || (v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype);

/**
 * The non-empty string values by path, at the top level and one level into maps and arrays. An empty string is no
 * value: our models store one where others leave the field out. Pure.
 */
function stringsOf(d: DocumentData): Map<string, string> {
  const strings = new Map<string, string>();
  const add = (path: string[], v: unknown): void => {
    if (typeof v === 'string' && v) strings.set(JSON.stringify(path), v.slice(0, MAX_COMPARED_CHARS));
  };
  for (const [key, value] of Object.entries(d)) {
    if (isNested(value)) for (const [inner, v] of Object.entries(value)) add([key, inner], v);
    else add([key], value);
  }
  return strings;
}

/** readable for `looksEncrypted`: tells whether a text looks encrypted on its own */
const READABLE_SAMPLE = 'Das ist ein ganz normaler lesbarer Text';

/**
 * W3: a readable text became an encrypted-looking one, in the same field, or in a new field while the readable one
 * was removed or retyped. A write with MAX_COMPARED_FIELDS or more such fields is not judged but taken for encrypted:
 * many harmless changes must not hide one. Pure.
 */
export function turnedEncrypted(before: DocumentData, after: DocumentData): boolean {
  const [old, now] = [stringsOf(before), stringsOf(after)];
  const changed = [...old].flatMap(([path, b]): [string, string][] => {
    const a = now.get(path);
    return a === undefined || a === b ? [] : [[b, a]];
  });
  const removed = [...old].filter(([path]) => !now.has(path)).map(([, b]) => b);
  const added = [...now].filter(([path]) => !old.has(path)).map(([, a]) => a);
  const moved = removed.length > 0 && added.length > 0;
  if (changed.length + (moved ? removed.length + added.length : 0) >= MAX_COMPARED_FIELDS) return true;
  if (changed.some(([b, a]) => looksEncrypted(b, a))) return true;
  if (!moved) return false;
  // one encrypted-looking text stands for all: every removed one is judged against it, not against every added one
  const encrypted = added.find((a) => looksEncrypted(READABLE_SAMPLE, a));
  return encrypted !== undefined && removed.some((b) => looksEncrypted(b, encrypted));
}

/** yyyyMMddHHm of a date, UTC, with m the tens digit of the minute. Pure. */
export const bucketOf = (at: Date): string => `${utcHourOf(at)}${at.toISOString().charAt(14)}`;

/** How often `count` has doubled since `threshold`: 0 from the threshold on, 1 from twice as much; -1 below it. Pure. */
export function stepOf(count: number, threshold: number): number {
  let step = -1;
  for (let next = threshold; count >= next; next *= 2) step++;
  return step;
}

interface Writer {
  /** what the counter id hashes */
  key: string;
  /** the uid, the account, or the auth type when there is no id */
  label: string;
  uid: string;
  isOwn: boolean;
  /** our own functions are not ruled out: never lock */
  mayBeOwn: boolean;
}

/** Auth types with a uid that are an end user for sure. */
const END_USER_TYPES: readonly string[] = ['app_user', 'api_key'];
/** App users, IAM users and calls without a service account: never our functions, whatever their id looks like. */
const FOREIGN_TYPES: readonly string[] = ['app_user', 'user', 'api_key', 'unauthenticated'];

async function writerOfChange(authType: string, authId: string | undefined): Promise<Writer> {
  const id = authId ?? '';
  if (writerOf(authType, authId).isUser) { // also an 'unknown' type with an id, which may be one of our own jobs
    return { key: id, label: id.slice(0, MAX_ID), uid: id.slice(0, MAX_ID), isOwn: false, mayBeOwn: !END_USER_TYPES.includes(authType) };
  }
  const own = FOREIGN_TYPES.includes(authType) ? '' : await runtimeAccountOf(CF_NAME);
  const isOwn = !!own && id.toLowerCase() === own.toLowerCase();
  const isAccount = authType === 'service_account' || isServiceAccount(id);
  const mayBeOwn = !FOREIGN_TYPES.includes(authType) && (isOwn || !id.includes('@') || (isAccount && !own));
  return { key: `${authType}:${id}`, label: (id || authType).slice(0, MAX_ID), uid: '', isOwn, mayBeOwn };
}

const counters = () => getFirestore().collection(SecurityCountersCollection);

/** The counts of a writer by bucket. */
type Buckets = Readonly<Record<string, Partial<WipeCounts> | undefined>>;

const dayOf = (bucket: string): string => bucket.slice(0, 8);
const dayDoc = (key: string, day: string) => counters().doc(`wipe_${hash16(key)}_${day}`);
const bucketsOf = (data: DocumentData | undefined): Buckets => (isNested(data?.['buckets']) ? data['buckets'] as Buckets : {});
const numberIn = (buckets: Buckets, bucket: string, field: keyof WipeCounts): number => Number(buckets[bucket]?.[field] ?? 0);

/** The bucket 10 minutes before. Pure. */
export function bucketBefore(bucket: string): string {
  const [y, mo, d, h, m] = [[0, 4], [4, 6], [6, 8], [8, 10], [10, 11]].map(([from, to]) => Number(bucket.slice(from, to)));
  return bucketOf(new Date(Date.UTC(y, mo - 1, d, h, (m - 1) * 10)));
}

/** Adds to the writer's counter and gives the buckets of that day, this write included. Throws when Firestore fails. */
async function tally(key: string, bucket: string, add: WipeCounts): Promise<Buckets> {
  const ref = dayDoc(key, dayOf(bucket));
  const increments = Object.fromEntries(Object.entries(add).filter(([, n]) => n > 0).map(([k, n]) => [k, FieldValue.increment(n)]));
  await ref.set(
    { kind: 'wipe', day: dayOf(bucket), buckets: { [bucket]: increments }, expireAt: Timestamp.fromMillis(Date.now() + COUNTER_TTL_MS) }, { merge: true });
  return bucketsOf((await ref.get()).data());
}

/** `tally`, and the totals of the bucket alone. */
export async function count(key: string, bucket: string, add: WipeCounts): Promise<WipeCounts> {
  const buckets = await tally(key, bucket, add);
  return { deletes: numberIn(buckets, bucket, 'deletes'), overwrites: numberIn(buckets, bucket, 'overwrites'), encrypted: numberIn(buckets, bucket, 'encrypted') };
}

/**
 * What a bucket raises with: its own count from the threshold on; from half of it on, the sum with the bucket before when that
 * one did not raise (its numbers would be reported twice); undefined when neither reaches the threshold. Pure.
 */
export function judgedCount(buckets: Buckets, bucket: string, field: keyof WipeCounts, threshold: number): number | undefined {
  const own = numberIn(buckets, bucket, field);
  if (own >= threshold) return own;
  if (own * 2 < threshold) return undefined;
  const before = bucketBefore(bucket);
  const sum = own + numberIn(buckets, before, field);
  return sum >= threshold && judgedCount(buckets, before, field, threshold) === undefined ? sum : undefined;
}

/** True when the stored claim carries `token`. One that cannot be read is somebody else's. */
async function isOwnClaim(id: string, token: string): Promise<boolean> {
  try {
    return (await counters().doc(id).get()).get('token') === token;
  } catch (error) {
    logger.warn(`${CF_NAME}: reading a claim failed (${safeErrorCode(error)})`);
    return false;
  }
}

/**
 * True when this run may raise: it created the claim, or the claim could not be written (better twice than never).
 * The SDK may send a `create` again whose answer got lost, and then reports our own claim as existing: the token tells.
 */
export async function claim(id: string): Promise<boolean> {
  const token = randomUUID();
  try {
    await counters().doc(id).create({ kind: 'wipeClaim', token, at: new Date().toISOString(), expireAt: Timestamp.fromMillis(Date.now() + COUNTER_TTL_MS) });
    return true;
  } catch (error) {
    if ((error as { code?: unknown } | undefined)?.code === ALREADY_EXISTS) return isOwnClaim(id, token);
    logger.warn(`${CF_NAME}: claiming failed (${safeErrorCode(error)})`);
    return true;
  }
}

export async function release(id: string): Promise<void> {
  try {
    await counters().doc(id).delete();
  } catch (error) {
    logger.warn(`${CF_NAME}: withdrawing a claim failed (${safeErrorCode(error)})`);
  }
}

/** Records the activity `activityId` and raises its event. False when the raise failed for good. Never throws. */
async function raise(
  rule: RansomwareRuleId, w: Writer, c: WriteChange, activityId: string, deadline: number, o: { total?: number; perDay?: boolean } = {},
): Promise<boolean> {
  const { total, perDay } = o;
  const window = await windowStateAt(c.at, AUDIT_WINDOW_READ_MS);
  const details: Record<string, string> = {
    signal: rule, collection: c.collection, writer: w.label, authType: c.authType.slice(0, 32),
    ...(perDay ? { period: 'day' } : {}), ...(window === 'none' ? {} : { window }),
  };
  const who = w.uid ? { uid: w.uid } : { loginName: w.label };
  let pending = false; // recorded by an earlier try of the same finding, which may have marked it
  try {
    pending = !await recordActivity({ type: 'ransomware', tenants: [], at: c.at.toISOString(), functionName: CF_NAME, ...who, details: { ...details, count: String(total ?? 1) } }, activityId);
  } catch (error) { // the alarm matters more than its record
    logger.error(`${CF_NAME}: recording ${rule} failed (${safeErrorCode(error)})`);
  }
  return raiseSurely({
    type: 'ransomware', tenants: [], subject: `${rule}:${w.label}`, rules: [rule], score: RANSOMWARE_RULE_SCORES[rule],
    activityKey: activityId, at: c.at, fields: { ...who, details }, ...(total === undefined ? {} : { count: total }),
  }, { caller: CF_NAME, autoLock: window === 'none' && !w.mayBeOwn && !perDay, deadline, pending });
}

const COUNT_RULES: readonly { rule: RansomwareRuleId; field: keyof WipeCounts; threshold: number }[] = [
  { rule: 'massWipe', field: 'deletes', threshold: WIPE_THRESHOLDS.deletes },
  { rule: 'massOverwrite', field: 'overwrites', threshold: WIPE_THRESHOLDS.overwrites },
  { rule: 'encryptedContent', field: 'encrypted', threshold: WIPE_THRESHOLDS.encrypted },
];

/** The buckets of the day; in its first hour with those of the day before, once a count needs them (from half its threshold on). */
async function withDayBefore(key: string, bucket: string, buckets: Buckets, touched: typeof COUNT_RULES): Promise<Buckets> {
  if (bucket.slice(8, 10) !== '00' || !touched.some((r) => numberIn(buckets, bucket, r.field) * 2 >= r.threshold)) return buckets;
  try {
    const day = dayOf(bucketBefore(`${dayOf(bucket)}000`));
    return { ...bucketsOf((await dayDoc(key, day).get()).data()), ...buckets };
  } catch (error) { // the count of the bucket alone still raises
    logger.warn(`${CF_NAME}: reading the day before failed (${safeErrorCode(error)})`);
    return buckets;
  }
}

/** W1–W3: counts the write and raises what it brought to a new step, in its 10 minutes or (W1 only, never locks) on its day. */
async function checkCounts(w: Writer, c: WriteChange, deadline: number): Promise<void> {
  const add = countsOf(c.before, c.after);
  const touched = COUNT_RULES.filter((r) => add[r.field] > 0);
  if (touched.length === 0) return;
  const bucket = bucketOf(c.at);
  const today = await tally(w.key, bucket, add);
  const raiseOnce = async (rule: RansomwareRuleId, slot: string, total: number, threshold: number, perDay: boolean): Promise<void> => {
    const step = stepOf(total, threshold);
    if (step < 0) return;
    const id = `${rule}_${hash16(w.key)}_${slot}_${step}`;
    const claimId = `wipeClaim_${id}`;
    if (!await claim(claimId)) return;
    if (!await raise(rule, w, c, `wipe_${id}`, deadline, { total, perDay })) await release(claimId);
  };
  const buckets = await withDayBefore(w.key, bucket, today, touched);
  const ofDay = add.deletes > 0 ? Object.keys(today).reduce((n, b) => n + numberIn(today, b, 'deletes'), 0) : 0;
  await Promise.all([
    ...touched.map(({ rule, field, threshold }) => raiseOnce(rule, bucket, judgedCount(buckets, bucket, field, threshold) ?? 0, threshold, false)),
    raiseOnce('massWipe', dayOf(bucket), ofDay, WIPE_DAY_DELETES, true),
  ]);
}

async function check(c: WriteChange, deadline: number): Promise<void> {
  if (!c.before && !c.after) return;
  const isCanary = canariesOf().docs.has(c.docId);
  if (!isCanary && !c.before) return; // a create is not counted
  const w = await writerOfChange(c.authType, c.authId);
  await Promise.all([
    // the id is the same for a redelivery: one activity, and the event may count one too many
    isCanary ? raise('canary', w, c, `canary_${hash16(`${c.collection}/${c.docId}|${c.at.toISOString()}|${w.key}`)}`, deadline) : undefined,
    w.isOwn ? undefined : checkCounts(w, c, deadline),
  ]);
}

/**
 * Counts one write of a high-value collection for its writer and raises W1, W2, W3 or W9. Resolves within
 * AUDIT_BUDGET_MS (nobody waits for it, and in a wipe the counter is slow) and never throws.
 */
export async function recordWrite(change: WriteChange): Promise<void> {
  const work = check(change, Date.now() + AUDIT_BUDGET_MS - AUDIT_MARK_RESERVE_MS).then(
    () => true,
    (error: unknown) => { logger.error(`${CF_NAME}: failed (${safeErrorCode(error)})`); return true; },
  );
  if (await withinBudget(work, AUDIT_BUDGET_MS) === undefined) logger.error(`${CF_NAME}: not done within ${AUDIT_BUDGET_MS} ms`);
}
