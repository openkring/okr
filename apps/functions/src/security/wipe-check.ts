// Mass deletes, mass overwrites, encrypted content and decoy documents per writer (spec 1.228 §4.9, Plan E: W1, W2,
// W3, W9). `recordWrite` judges one write of a high-value collection; audit-triggers.ts calls it.
//
// - One counter per writer and 10-minute bucket, `security-counters/wipe_<hash16(writer)>_<yyyyMMddHHm>` (fields
//   `deletes`, `overwrites`, `encrypted`; no uid or email). The bucket comes from the time of the write.
// - A wipe is many parallel runs on that doc. An atomic increment loses none of them, a transaction would; the read
//   after it sees at least this write, so the run that reads the threshold or more raises.
// - A finding raises at the threshold and at each doubling of the count. The claim doc
//   `wipeClaim_<rule>_<hash16(writer)>_<bucket>_<step>` lets one of the parallel runs through; it is withdrawn when the
//   raise fails for good, so the next write tries again.
// - A redelivered event counts twice (at least once delivery, rare): knowing it would cost one more doc per write.
// - Our own functions are not counted. A writer that may be one of them (own account unknown, or a service account
//   without an email) is counted, but never locks. A decoy doc raises for every writer.
// - Never throws. Activities and events carry the collection, the count and the writer, never a document's content.
import { FieldValue, getFirestore, Timestamp } from 'firebase-admin/firestore';
import type { DocumentData } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { looksEncrypted, RANSOMWARE_RULE_SCORES, WIPE_THRESHOLDS } from '@okr/security-event-util';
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
/** W3 compares at most this many changed string fields of a write, and this many characters of each */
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

/** The string values of a doc that the write changed, at the top level and one level into maps and arrays. Pure. */
function* changedStrings(before: DocumentData, after: DocumentData): Generator<[string, string]> {
  for (const key of Object.keys(before)) {
    const [b, a] = [before[key] as unknown, after[key] as unknown];
    if (typeof b === 'string') {
      if (typeof a === 'string' && a !== b) yield [b, a];
    } else if (isNested(b) && isNested(a)) {
      for (const inner of Object.keys(b)) {
        const [x, y] = [b[inner], a[inner]];
        if (typeof x === 'string' && typeof y === 'string' && x !== y) yield [x, y];
      }
    }
  }
}

/** W3: a readable text field became an encrypted-looking one (bounded by MAX_COMPARED_FIELDS and MAX_COMPARED_CHARS). Pure. */
export function turnedEncrypted(before: DocumentData, after: DocumentData): boolean {
  let compared = 0;
  for (const [b, a] of changedStrings(before, after)) {
    if (looksEncrypted(b.slice(0, MAX_COMPARED_CHARS), a.slice(0, MAX_COMPARED_CHARS))) return true;
    if (++compared >= MAX_COMPARED_FIELDS) return false;
  }
  return false;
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

/** App users, IAM users and calls without a service account: never our functions, whatever their id looks like. */
const FOREIGN_TYPES: readonly string[] = ['app_user', 'user', 'api_key', 'unauthenticated'];

async function writerOfChange(authType: string, authId: string | undefined): Promise<Writer> {
  const id = authId ?? '';
  if (writerOf(authType, authId).isUser) return { key: id, label: id.slice(0, MAX_ID), uid: id.slice(0, MAX_ID), isOwn: false, mayBeOwn: false };
  const own = FOREIGN_TYPES.includes(authType) ? '' : await runtimeAccountOf(CF_NAME);
  const isOwn = !!own && id.toLowerCase() === own.toLowerCase();
  const isAccount = authType === 'service_account' || isServiceAccount(id);
  const mayBeOwn = !FOREIGN_TYPES.includes(authType) && (isOwn || !id.includes('@') || (isAccount && !own));
  return { key: `${authType}:${id}`, label: (id || authType).slice(0, MAX_ID), uid: '', isOwn, mayBeOwn };
}

const counters = () => getFirestore().collection(SecurityCountersCollection);

/** Adds to the writer's counter of the bucket and gives its totals, this write included. Throws when Firestore fails. */
export async function count(key: string, bucket: string, add: WipeCounts): Promise<WipeCounts> {
  const ref = counters().doc(`wipe_${hash16(key)}_${bucket}`);
  const increments = Object.fromEntries(Object.entries(add).filter(([, n]) => n > 0).map(([k, n]) => [k, FieldValue.increment(n)]));
  await ref.set({ kind: 'wipe', bucket, ...increments, expireAt: Timestamp.fromMillis(Date.now() + COUNTER_TTL_MS) }, { merge: true });
  const snap = await ref.get();
  const total = (field: keyof WipeCounts): number => Number(snap.get(field) ?? 0);
  return { deletes: total('deletes'), overwrites: total('overwrites'), encrypted: total('encrypted') };
}

/** True when this run may raise: it created the claim, or the claim could not be written (better twice than never). */
export async function claim(id: string): Promise<boolean> {
  try {
    await counters().doc(id).create({ kind: 'wipeClaim', at: new Date().toISOString(), expireAt: Timestamp.fromMillis(Date.now() + COUNTER_TTL_MS) });
    return true;
  } catch (error) {
    if ((error as { code?: unknown } | undefined)?.code === ALREADY_EXISTS) return false;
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
  rule: RansomwareRuleId, w: Writer, c: WriteChange, activityId: string, deadline: number, total?: number,
): Promise<boolean> {
  const window = await windowStateAt(c.at, AUDIT_WINDOW_READ_MS);
  const details: Record<string, string> = {
    signal: rule, collection: c.collection, count: String(total ?? 1), writer: w.label, authType: c.authType.slice(0, 32),
    ...(window === 'none' ? {} : { window }),
  };
  const who = w.uid ? { uid: w.uid } : { loginName: w.label };
  let pending = false; // recorded by an earlier try of the same finding, which may have marked it
  try {
    pending = !await recordActivity({ type: 'ransomware', tenants: [], at: c.at.toISOString(), functionName: CF_NAME, ...who, details }, activityId);
  } catch (error) { // the alarm matters more than its record
    logger.error(`${CF_NAME}: recording ${rule} failed (${safeErrorCode(error)})`);
  }
  return raiseSurely({
    type: 'ransomware', tenants: [], subject: `${rule}:${w.label}`, rules: [rule], score: RANSOMWARE_RULE_SCORES[rule],
    activityKey: activityId, at: c.at, fields: { ...who, details }, ...(total === undefined ? {} : { count: total }),
  }, { caller: CF_NAME, autoLock: window === 'none' && !w.mayBeOwn, deadline, pending });
}

const COUNT_RULES: readonly { rule: RansomwareRuleId; field: keyof WipeCounts; threshold: number }[] = [
  { rule: 'massWipe', field: 'deletes', threshold: WIPE_THRESHOLDS.deletes },
  { rule: 'massOverwrite', field: 'overwrites', threshold: WIPE_THRESHOLDS.overwrites },
  { rule: 'encryptedContent', field: 'encrypted', threshold: WIPE_THRESHOLDS.encrypted },
];

/** W1–W3: counts the write and raises what it brought to a new step. */
async function checkCounts(w: Writer, c: WriteChange, deadline: number): Promise<void> {
  const add = countsOf(c.before, c.after);
  const touched = COUNT_RULES.filter((r) => add[r.field] > 0);
  if (touched.length === 0) return;
  const bucket = bucketOf(c.at);
  const totals = await count(w.key, bucket, add);
  await Promise.all(touched.map(async ({ rule, field, threshold }) => {
    const step = stepOf(totals[field], threshold);
    if (step < 0) return;
    const id = `${rule}_${hash16(w.key)}_${bucket}_${step}`;
    const claimId = `wipeClaim_${id}`;
    if (!await claim(claimId)) return;
    if (!await raise(rule, w, c, `wipe_${id}`, deadline, totals[field])) await release(claimId);
  }));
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
