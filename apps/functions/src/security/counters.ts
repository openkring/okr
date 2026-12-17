// Attempt counters of the security event detection (spec 1.228): failed logins and reset requests,
// counted per account and per client IP in hourly docs of the server-only `security-counters`
// collection. The scheduled sweep reads them (readCounters); nothing here ever decides about a
// login or a reset, and counting never throws: a failed counter must not change an answer.
//
// - Document ids carry a sha256 prefix only, never an email, login name, uid or IP.
// - Attempt docs expire after 7 days (Firestore TTL on `expireAt`).
// - `raised_<hash>` docs are the sweep's claims on a finding (claimFinding / releaseFinding).
import { createHash } from 'node:crypto';
import { FieldValue, getFirestore, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { SecurityCountersCollection } from '@okr/shared-models';

export type CounterKind = 'loginFailed' | 'resetRequested';

export interface Attempt {
  kind: CounterKind;
  /** the uid for a known account, else the normalized input prefixed with the tenant (`scs:anna`); '' = none */
  account: string;
  known: boolean;
  ip: string;
  tenants: string[];
  loginName: string;
}

export interface CounterDoc {
  kind: CounterKind;
  by: 'account' | 'ip';
  subject: string;
  known: boolean;
  tenants: string[];
  loginName: string;
  /** yyyyMMddHH, UTC */
  hour: string;
  /** minute 'MM' → attempts */
  m: Record<string, number>;
  /** 'ip' docs: hash16 of each unknown login name */
  unknownNames: string[];
  updatedAt: string;
  expireAt: Timestamp;
}

const KINDS: readonly string[] = ['loginFailed', 'resetRequested'];
const TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** countAttempt gives up after this long; a login answer never waits longer for its counter */
const COUNT_TIMEOUT_MS = 1_000;
const HOUR_MS = 60 * 60 * 1000;

/** First 16 hex chars of the sha256. */
export const hash16 = (value: string): string => createHash('sha256').update(value).digest('hex').slice(0, 16);

export function counterId(kind: CounterKind, by: 'account' | 'ip', subject: string, hour: string): string {
  return `${kind}_${by}_${hash16(subject)}_${hour}`;
}

/** yyyyMMddHH of a date, UTC. */
const hourOf = (d: Date): string => d.toISOString().slice(0, 13).replace(/[-T]/g, '');

const collection = () => getFirestore().collection(SecurityCountersCollection);

async function write(a: Attempt, now: Date): Promise<void> {
  const hour = hourOf(now);
  const minute = now.toISOString().slice(14, 16);
  const common = {
    kind: a.kind,
    hour,
    known: a.known,
    tenants: FieldValue.arrayUnion(...a.tenants),
    m: { [minute]: FieldValue.increment(1) },
    updatedAt: now.toISOString(),
    expireAt: Timestamp.fromMillis(now.getTime() + TTL_MS),
  };
  const writes: Promise<unknown>[] = [];
  if (a.account) {
    writes.push(collection().doc(counterId(a.kind, 'account', a.account, hour)).set(
      { ...common, by: 'account', subject: a.account, loginName: a.loginName }, { merge: true }));
  }
  if (a.ip && a.ip !== 'unknown') {
    // an unknown login name is kept as a hash only, so the doc can tell "many names" without holding them
    const unknown = !a.known && a.loginName ? { unknownNames: FieldValue.arrayUnion(hash16(a.loginName)) } : {};
    writes.push(collection().doc(counterId(a.kind, 'ip', a.ip, hour)).set(
      { ...common, ...unknown, by: 'ip', subject: a.ip, loginName: '' }, { merge: true }));
  }
  await Promise.all(writes);
}

/** Counts one attempt on its account and its IP. Never throws; gives up after 1 s. */
export async function countAttempt(a: Attempt, now: Date = new Date()): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = write(a, now).catch((error: unknown) => {
      logger.warn(`security counters: counting a ${a.kind} attempt failed (${errorCode(error)})`);
    });
    const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, COUNT_TIMEOUT_MS); });
    await Promise.race([work, timeout]);
  } catch (error) {
    logger.warn(`security counters: counting a ${a.kind} attempt failed (${errorCode(error)})`);
  } finally {
    clearTimeout(timer);
  }
}

/** The error code or message only — never the raw object. */
function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) return String((error as { code: unknown }).code);
  return error instanceof Error ? error.message : String(error);
}

/** The attempt counter docs updated at or after `sinceIso` (the collection holds other docs too). */
export async function readCounters(sinceIso: string): Promise<CounterDoc[]> {
  const snap = await collection().where('updatedAt', '>=', sinceIso).get();
  return snap.docs
    .map((d) => d.data() as Partial<CounterDoc>)
    .filter((d) => typeof d.kind === 'string' && KINDS.includes(d.kind))
    .map((d) => ({ ...d, m: d.m ?? {}, unknownNames: d.unknownNames ?? [], tenants: d.tenants ?? [] }) as CounterDoc);
}

/** ISO time (to the minute) of the newest attempt on an account in the current and the `hours` previous hours; '' when none. */
export async function lastAttemptAt(kind: CounterKind, account: string, now: Date, hours: number): Promise<string> {
  for (let i = 0; i <= hours; i++) {
    const hour = hourOf(new Date(now.getTime() - i * HOUR_MS));
    const snap = await collection().doc(counterId(kind, 'account', account, hour)).get();
    const m = (snap.data()?.['m'] ?? {}) as Record<string, number>;
    const minute = Object.keys(m).filter((k) => m[k] > 0).sort().pop();
    if (minute) return `${hour.slice(0, 4)}-${hour.slice(4, 6)}-${hour.slice(6, 8)}T${hour.slice(8, 10)}:${minute}:00.000Z`;
  }
  return '';
}

const claimRef = (key: string) => collection().doc(`raised_${hash16(key)}`);

/** True only when `count` is higher than the one claimed before (race-safe). */
export async function claimFinding(key: string, count: number): Promise<boolean> {
  const ref = claimRef(key);
  return getFirestore().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const stored = snap.data()?.['count'];
    if (typeof stored === 'number' && stored >= count) return false;
    tx.set(ref, { at: new Date().toISOString(), count, expireAt: Timestamp.fromMillis(Date.now() + TTL_MS) });
    return true;
  });
}

/** Withdraws a claim, so a caller whose work failed after claiming can claim again. */
export async function releaseFinding(key: string): Promise<void> {
  await claimRef(key).delete();
}
