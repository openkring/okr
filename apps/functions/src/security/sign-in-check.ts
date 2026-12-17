// Sign-ins that no app session covered (spec 1.228 §4.1). An app calls registerSession right after a
// sign-in, which evaluates the session rules. A stolen password used directly against Google's API
// never opens the app: so every successful sign-in is recorded as an activity, and the sweep evaluates
// those without a session of the same user on the same network (ASN).
//
// Logs carry error codes only, never an email, login name, uid or IP.
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { SecurityActivityCollection, UserCollection } from '@okr/shared-models';
import type { Roles, SecurityActivityModel } from '@okr/shared-models';
import { safeErrorCode } from '../_shared/error-code';
import { recordActivity } from './activity';
import { claimedCounts, hash16 } from './counters';
import { geoLookup } from './geo';
import { rememberNetwork } from './known-networks';
import { checkSession } from './session-signals';
import { assertTimeLeft, forEachInTime, SWEEP_NAME, withClaim } from './sweep-step';
import type { SweepContext } from './sweep-step';

/** a login answer waits at most this long for recordSignIn, geo lookup included */
export const RECORD_SIGN_IN_MS = 1_000;

const MINUTE_MS = 60_000;
/** activities read per run: the oldest sign-in checked plus the time a session may start before it */
const LOAD_WINDOW_MS = 45 * MINUTE_MS;
/** younger sign-ins wait for the next run: their session may still start */
const MIN_AGE_MS = 3 * MINUTE_MS;
const MAX_AGE_MS = 35 * MINUTE_MS;
const COVERED_BEFORE_MS = 2 * MINUTE_MS;
const COVERED_AFTER_MS = 10 * MINUTE_MS;
/** activity docs read per getAll call */
const DOCS_PER_READ = 300;
/** log entries recorded at the same time */
const RECORDS_AT_ONCE = 20;

export interface SignIn {
  uid: string;
  method: 'password' | 'loginId' | 'passkey';
  /** ISO 8601 UTC, ms */
  at: string;
  ip: string;
  userAgent: string;
  /** activity id; without it every call records a new activity */
  id?: string;
}

/** The function that saw the sign-in. */
const FUNCTION_OF: Readonly<Record<SignIn['method'], string>> = { password: SWEEP_NAME, loginId: 'loginWithLoginId', passkey: 'passkey' };

async function userOf(uid: string): Promise<Record<string, unknown> | undefined> {
  return (await getFirestore().collection(UserCollection).doc(uid).get()).data();
}

const tenantsOf = (user: Record<string, unknown> | undefined): string[] => (user?.['tenants'] as string[] | undefined) ?? [];

/** Records a successful sign-in as a `signIn` activity (under `system` without a users doc). Never throws. */
export async function recordSignIn(s: SignIn): Promise<void> {
  try {
    const [user, geo] = await Promise.all([userOf(s.uid), geoLookup(s.ip)]);
    await recordActivity({
      type: 'signIn',
      tenants: tenantsOf(user),
      at: s.at,
      uid: s.uid,
      personKey: String(user?.['personKey'] ?? ''),
      loginName: String(user?.['loginEmail'] ?? ''),
      authMethod: s.method,
      ip: s.ip,
      country: geo.country,
      asn: geo.asn,
      asnOrg: geo.asnOrg,
      userAgent: s.userAgent.slice(0, 512),
      functionName: FUNCTION_OF[s.method],
    }, s.id);
  } catch (error) {
    logger.error(`recordSignIn: sign-in not recorded (${safeErrorCode(error)})`);
  }
}

/** Records the password sign-ins of the log that are not recorded yet. Proxied ones are recorded by loginWithLoginId itself. */
async function recordLogEntries({ entries, deadline }: SweepContext): Promise<void> {
  const signIns = entries
    .filter((e) => e.outcome === 'ok' && e.uid !== '' && !e.proxied)
    .map((e) => ({ uid: e.uid, method: 'password' as const, at: e.at, ip: e.ip, userAgent: e.userAgent, id: `log_${hash16(e.id)}` }));
  const activities = getFirestore().collection(SecurityActivityCollection);
  const missing: typeof signIns = [];
  for (let i = 0; i < signIns.length; i += DOCS_PER_READ) {
    const chunk = signIns.slice(i, i + DOCS_PER_READ);
    const snaps = await getFirestore().getAll(...chunk.map((s) => activities.doc(s.id)));
    missing.push(...chunk.filter((_, j) => !snaps[j].exists)); // getAll answers in the order of the refs
  }
  for (let i = 0; i < missing.length; i += RECORDS_AT_ONCE) {
    assertTimeLeft(deadline);
    await Promise.all(missing.slice(i, i + RECORDS_AT_ONCE).map(recordSignIn));
  }
}

type Activity = SecurityActivityModel & { okey: string };

const claimKeyOf = (a: Activity): string => `signin|${a.okey}`;

/** True when a session of the same user on the same network started around the sign-in. */
function isCovered(signIn: Activity, sessionStarts: readonly Activity[]): boolean {
  const at = Date.parse(signIn.at);
  return sessionStarts.some((s) => {
    const after = Date.parse(s.at) - at;
    return s.uid === signIn.uid && s.asn === signIn.asn && after >= -COVERED_BEFORE_MS && after <= COVERED_AFTER_MS;
  });
}

/**
 * The sign-ins to evaluate, oldest first (they leave the window first): per user and network the newest
 * uncovered one. A claimed sign-in settles all older ones of its user and network, so they never come back. Pure.
 */
function uncheckedSignIns(signIns: readonly Activity[], sessionStarts: readonly Activity[], claimed: ReadonlyMap<string, number>): Activity[] {
  const settled = new Set<string>();
  const found: Activity[] = [];
  for (const a of [...signIns].sort((x, y) => (x.at < y.at ? 1 : -1))) {
    const pair = `${a.uid}|${a.asn}`;
    if (settled.has(pair)) continue;
    const isClaimed = claimed.has(claimKeyOf(a));
    if (!isClaimed && isCovered(a, sessionStarts)) continue;
    settled.add(pair);
    if (!isClaimed) found.push(a);
  }
  return found.reverse();
}

async function checkSignIn(a: Activity, now: Date): Promise<void> {
  const user = await userOf(a.uid);
  if (!user) return; // recorded under `system`; there is no account whose habits could be compared
  await checkSession({
    uid: a.uid, personKey: a.personKey, loginName: a.loginName, tenants: tenantsOf(user), roles: user['roles'] as Roles | undefined,
    now: new Date(a.at), late: true,
    geo: { country: a.country, asn: a.asn, asnOrg: a.asnOrg }, ip: a.ip, userAgent: a.userAgent, device: '', sessionKey: '', activityKey: a.okey,
    withTrip: true, recentCountries: [], details: { method: a.authMethod },
  });
  // the time of the run: an older one would move lastSeen back
  await rememberNetwork(a.uid, a.asn, '', now.toISOString(), a.country);
}

/** Sweep step: records the password sign-ins of the log, then evaluates the sign-ins that no app session covered, each once. */
export async function checkSignIns(ctx: SweepContext): Promise<void> {
  await recordLogEntries(ctx);

  const nowMs = ctx.now.getTime();
  const snap = await getFirestore().collection(SecurityActivityCollection).where('at', '>=', new Date(nowMs - LOAD_WINDOW_MS).toISOString()).get();
  const activities = snap.docs.map((d) => ({ ...(d.data() as SecurityActivityModel), okey: d.id }));
  const signIns = activities.filter((a) => {
    const age = nowMs - Date.parse(a.at);
    return a.type === 'signIn' && a.uid !== '' && age >= MIN_AGE_MS && age <= MAX_AGE_MS;
  });
  const unchecked = uncheckedSignIns(signIns, activities.filter((a) => a.type === 'sessionStart'), await claimedCounts(signIns.map(claimKeyOf)));

  const errors = await forEachInTime(unchecked, ctx.deadline, 'checking a sign-in', (a) =>
    withClaim(claimKeyOf(a), 1, () => checkSignIn(a, ctx.now)));
  if (errors.length) throw errors[0];
}
