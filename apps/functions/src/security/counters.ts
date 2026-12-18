// Attempt counters of the security event detection (spec 1.228): failed logins and reset requests,
// counted per account and per client IP in hourly docs of the server-only `security-counters`
// collection. The scheduled sweep reads them (readCounters); nothing here ever decides about a
// login or a reset, and counting never throws: a failed counter must not change an answer.
//
// - Document ids carry a sha256 prefix only, never an email, login name, uid or IP.
// - Attempt docs expire after 7 days (Firestore TTL on `expireAt`).
// - `raised_<hash>` docs are claims on a finding: the sweep's (claimFinding / releaseFinding) and the automatic lock's (lock.ts).
import { createHash } from 'node:crypto';
import { FieldValue, getFirestore, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { SecurityCountersCollection } from '@okr/shared-models';
import { atMost } from '../_shared/at-most';
import { errorCode } from '../_shared/error-code';
import { networkOf } from './network-of';

export type CounterKind = 'loginFailed' | 'resetRequested';

export interface Attempt {
  kind: CounterKind;
  /** the uid for a known account, else the attempted email or `unknownAccountOf` a login name; '' = none */
  account: string;
  known: boolean;
  ip: string;
  loginName: string;
}

export interface CounterDoc {
  kind: CounterKind;
  by: 'account' | 'ip';
  /** the account, or the network of the IP (networkOf) */
  subject: string;
  /** 'account' docs only (an ip doc would only reflect its last attempt) */
  known?: boolean;
  loginName: string;
  /** yyyyMMddHH, UTC */
  hour: string;
  /** minute 'MM' → attempts */
  m: Record<string, number>;
  /** 'ip' docs: the first 3 hex chars of the sha256 of each unknown login name, so at most 4096 values per doc */
  unknownNames: string[];
  updatedAt: string;
  expireAt: Timestamp;
}

const KINDS: readonly string[] = ['loginFailed', 'resetRequested'];
const TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** countAttempt gives up after this long; a login answer never waits longer for its counter */
const COUNT_TIMEOUT_MS = 1_000;
/** longest login name or unknown account the counters keep (and hash): caller input is unbounded */
const MAX_INPUT_CHARS = 100;
const NAME_HASH_CHARS = 3;
const HOUR_MS = 60 * 60 * 1000;
/** claim docs read per getAll call */
const CLAIMS_PER_READ = 300;

/** what a tenant id may look like: the caller sends it unchecked */
const TENANT_ID = /^[\w-]{1,40}$/;

/** The account of an unknown login name (`scs:anna`); a tenant id that cannot be one is left out. */
export const unknownAccountOf = (tenantId: string, loginName: string): string =>
  `${TENANT_ID.test(tenantId) ? tenantId : ''}:${loginName}`;

/** First 16 hex chars of the sha256. */
export const hash16 = (value: string): string => createHash('sha256').update(value).digest('hex').slice(0, 16);

export function counterId(kind: CounterKind, by: 'account' | 'ip', subject: string, hour: string): string {
  return `${kind}_${by}_${hash16(subject)}_${hour}`;
}

/** yyyyMMddHH of a date, UTC. */
const hourOf = (d: Date): string => d.toISOString().slice(0, 13).replace(/[-T]/g, '');

/** ISO time of a counter minute: `hour` as yyyyMMddHH (UTC), `minute` as MM. */
export const minuteIso = (hour: string, minute: string): string =>
  `${hour.slice(0, 4)}-${hour.slice(4, 6)}-${hour.slice(6, 8)}T${hour.slice(8, 10)}:${minute}:00.000Z`;

const collection = () => getFirestore().collection(SecurityCountersCollection);

async function write(a: Attempt, now: Date): Promise<void> {
  const hour = hourOf(now);
  const minute = now.toISOString().slice(14, 16);
  const loginName = a.loginName.slice(0, MAX_INPUT_CHARS);
  const account = a.known ? a.account : a.account.slice(0, MAX_INPUT_CHARS);
  const common = {
    kind: a.kind,
    hour,
    m: { [minute]: FieldValue.increment(1) },
    updatedAt: now.toISOString(),
    expireAt: Timestamp.fromMillis(now.getTime() + TTL_MS),
  };
  const writes: Promise<unknown>[] = [];
  if (account) {
    writes.push(collection().doc(counterId(a.kind, 'account', account, hour)).set(
      { ...common, by: 'account', subject: account, known: a.known, loginName }, { merge: true }));
  }
  const ip = networkOf(a.ip);
  if (ip && ip !== 'unknown') {
    // an unknown login name is kept as a 3-char hash prefix only: the doc tells "many names" but stays small
    const unknown = !a.known && account && loginName
      ? { unknownNames: FieldValue.arrayUnion(hash16(loginName).slice(0, NAME_HASH_CHARS)) } : {};
    writes.push(collection().doc(counterId(a.kind, 'ip', ip, hour)).set(
      { ...common, ...unknown, by: 'ip', subject: ip, loginName: '' }, { merge: true }));
  }
  await Promise.all(writes);
}

/**
 * Counts one attempt on its account and its IP. Never throws; gives up after 1 s.
 * `resolve` may first look the attempt up (e.g. the account behind an email): the 1 s covers the lookup too.
 */
export async function countAttemptAfter(resolve: () => Promise<Attempt>, now: Date = new Date()): Promise<void> {
  try {
    const work = resolve().then((a) => write(a, now)).catch((error: unknown) => {
      logger.warn(`security counters: counting an attempt failed (${errorCode(error)})`);
    });
    await atMost(COUNT_TIMEOUT_MS, work);
  } catch (error) {
    logger.warn(`security counters: counting an attempt failed (${errorCode(error)})`);
  }
}

/** Counts one attempt on its account and its IP. Never throws; gives up after 1 s. */
export const countAttempt = (a: Attempt, now?: Date): Promise<void> => countAttemptAfter(async () => a, now);

/** Read one by one, each with its own limit: a flood of invented names or addresses must not push out a member. */
export type CounterGroup = 'known' | 'ip' | 'unknown';

/**
 * Docs read per group, sized for the 512 MiB and the time of the sweep. In memory a doc takes at most about:
 * - known: 10 KB (60 minutes at 150 B, the names). 523 accounts x 2 kinds x 3 hours (70 minutes touch at
 *   most 3) = 3138 docs, so a member is never cut off. 3500 docs = 35 MB
 * - ip: 330 KB (4096 name hashes at 80 B). 400 docs = 131 MB, reached only with millions of attempts. No
 *   ordinary hour has failed logins from 400 networks
 * - unknown: 10 KB. 2000 docs = 20 MB
 * Together at most 190 MB and 5900 docs, a few seconds. The sweep adds its samples (see MAX_SAMPLES there).
 */
export const COUNTER_LIMITS: Readonly<Record<CounterGroup, number>> = { known: 3500, ip: 400, unknown: 2000 };

/**
 * The attempt counter docs of a group updated at or after `sinceIso`, newest first; truncated when there are
 * more than its limit. Indexes: by, known, updatedAt DESC and by, updatedAt DESC.
 */
export async function readCounters(group: CounterGroup, sinceIso: string): Promise<{ docs: CounterDoc[]; truncated: boolean }> {
  const ofGroup = group === 'ip'
    ? collection().where('by', '==', 'ip')
    : collection().where('by', '==', 'account').where('known', '==', group === 'known');
  const limit = COUNTER_LIMITS[group];
  const snap = await ofGroup.where('updatedAt', '>=', sinceIso).orderBy('updatedAt', 'desc').limit(limit + 1).get();
  const docs = snap.docs.slice(0, limit)
    .map((d) => d.data() as Partial<CounterDoc>)
    .filter((d) => typeof d.kind === 'string' && KINDS.includes(d.kind))
    .map((d) => ({ ...d, m: d.m ?? {}, unknownNames: d.unknownNames ?? [] }) as CounterDoc);
  return { docs, truncated: snap.docs.length > limit };
}

/** ISO time (to the minute) of the newest attempt on an account at or before `now`, in its hour and the `hours` previous ones; '' when none. */
export async function lastAttemptAt(kind: CounterKind, account: string, now: Date, hours: number): Promise<string> {
  const nowIso = now.toISOString();
  for (let i = 0; i <= hours; i++) {
    const hour = hourOf(new Date(now.getTime() - i * HOUR_MS));
    const snap = await collection().doc(counterId(kind, 'account', account, hour)).get();
    const m = (snap.data()?.['m'] ?? {}) as Record<string, number>;
    const minute = Object.keys(m).filter((k) => m[k] > 0 && minuteIso(hour, k) <= nowIso).sort().pop();
    if (minute) return minuteIso(hour, minute);
  }
  return '';
}

/** The claim doc of a key and its content, for a caller that claims inside its own transaction (lock.ts); others use claimFinding. */
export const claimRef = (key: string) => collection().doc(`raised_${hash16(key)}`);
export const claimOf = (count: number) => ({ at: new Date().toISOString(), count, expireAt: Timestamp.fromMillis(Date.now() + TTL_MS) });

/** The claimed count of each key that has a claim. A snapshot for planning only: claimFinding decides. */
export async function claimedCounts(keys: readonly string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (let i = 0; i < keys.length; i += CLAIMS_PER_READ) {
    const chunk = keys.slice(i, i + CLAIMS_PER_READ);
    const snaps = await getFirestore().getAll(...chunk.map(claimRef));
    snaps.forEach((snap, j) => { // getAll answers in the order of the refs
      const count = snap.data()?.['count'];
      if (typeof count === 'number') counts.set(chunk[j], count);
    });
  }
  return counts;
}

/** True only when `count` is higher than the one claimed before (race-safe). */
export async function claimFinding(key: string, count: number): Promise<boolean> {
  const ref = claimRef(key);
  return getFirestore().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const stored = snap.data()?.['count'];
    if (typeof stored === 'number' && stored >= count) return false;
    tx.set(ref, claimOf(count));
    return true;
  });
}

/** Withdraws a claim, so a caller whose work failed after claiming can claim again. */
export async function releaseFinding(key: string): Promise<void> {
  await claimRef(key).delete();
}
