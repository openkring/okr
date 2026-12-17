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
import type { AuthLogEntry } from './auth-log';
import { EMPTY_GEO } from './geo';
import type { Geo } from './geo';
import { rememberNetwork } from './known-networks';
import { accountSignals, checkSession } from './session-signals';
import { allInTime, forEachInTime, geoCache, isFromOurServer, SWEEP_NAME, throwCollected, withClaim } from './sweep-step';
import type { GeoOf, SweepContext } from './sweep-step';

/** a login answer waits at most this long for recordSignIn */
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
/** the share of the step's time that recording log entries may use: the check needs the rest */
const RECORD_BUDGET_MS = 10_000;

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

async function writeSignIn(s: SignIn, geo: Geo): Promise<void> {
  const user = await userOf(s.uid);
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
}

/**
 * Records a successful sign-in as a `signIn` activity (under `system` without a users doc). Never throws.
 * Without country and network: a login must not wait for the geo databases, the sweep adds them.
 */
export async function recordSignIn(s: SignIn): Promise<void> {
  try {
    await writeSignIn(s, EMPTY_GEO);
  } catch (error) {
    logger.error(`recordSignIn: sign-in not recorded (${safeErrorCode(error)})`);
  }
}

const activityIdOf = (e: AuthLogEntry): string => `log_${hash16(e.id)}`;

/** The newest entry of each user and address before all others, so that a flood from one place comes last. Pure. */
function newestFirst(entries: readonly AuthLogEntry[]): AuthLogEntry[] {
  const seen = new Set<string>();
  const first: AuthLogEntry[] = [];
  const rest: AuthLogEntry[] = [];
  for (const e of entries) {
    const key = `${e.uid}|${e.ip}`;
    (seen.has(key) ? rest : first).push(e);
    seen.add(key);
  }
  return [...first, ...rest];
}

async function notRecorded(entries: readonly AuthLogEntry[]): Promise<AuthLogEntry[]> {
  const activities = getFirestore().collection(SecurityActivityCollection);
  const missing: AuthLogEntry[] = [];
  for (let i = 0; i < entries.length; i += DOCS_PER_READ) {
    const chunk = entries.slice(i, i + DOCS_PER_READ);
    const snaps = await getFirestore().getAll(...chunk.map((e) => activities.doc(activityIdOf(e))));
    missing.push(...chunk.filter((_, j) => !snaps[j].exists)); // getAll answers in the order of the refs
  }
  return missing;
}

/**
 * Records the password sign-ins of the log that are not recorded yet, except those of our own server:
 * loginWithLoginId records them itself. Never throws: what failed is returned, the check goes on.
 */
async function recordLogEntries({ signIns, deadline }: SweepContext, geoOf: GeoOf): Promise<unknown[]> {
  const recordDeadline = Math.min(deadline, Date.now() + RECORD_BUDGET_MS);
  let missing: AuthLogEntry[];
  try {
    missing = await notRecorded(newestFirst(signIns.filter((e) => e.outcome === 'ok' && e.uid !== '')));
  } catch (error) {
    logger.error(`${SWEEP_NAME}: reading the recorded sign-ins failed (${safeErrorCode(error)})`);
    return [error];
  }
  return allInTime(missing, recordDeadline, 'recording a sign-in', async (e) => {
    const geo = await geoOf(e.ip);
    if (isFromOurServer(e, geo)) return;
    await writeSignIn({ uid: e.uid, method: 'password', at: e.at, ip: e.ip, userAgent: e.userAgent, id: activityIdOf(e) }, geo);
  });
}

type Activity = SecurityActivityModel & { okey: string };

const claimKeyOf = (a: Activity): string => `signin|${a.okey}`;

/** Adds country and network to the sign-ins recorded without them, here and in the stored activity. Never throws. */
function addMissingGeo(signIns: readonly Activity[], deadline: number, geoOf: GeoOf): Promise<unknown[]> {
  const missing = signIns.filter((a) => !a.country && !a.asn);
  return allInTime(missing, deadline, 'adding the network of a sign-in', async (a) => {
    const { country, asn, asnOrg } = await geoOf(a.ip);
    if (!country && !asn) return; // still unknown
    Object.assign(a, { country, asn, asnOrg });
    await getFirestore().collection(SecurityActivityCollection).doc(a.okey).update({ country, asn, asnOrg });
  });
}

/** True when a session of the same user on the same network started around the sign-in. */
function isCovered(signIn: Activity, sessionStarts: readonly Activity[]): boolean {
  const at = Date.parse(signIn.at);
  return sessionStarts.some((s) => {
    const after = Date.parse(s.at) - at;
    return s.uid === signIn.uid && s.asn === signIn.asn && after >= -COVERED_BEFORE_MS && after <= COVERED_AFTER_MS;
  });
}

/**
 * The sign-ins to evaluate, oldest first (they leave the window first): per user, network and country the
 * newest uncovered one. A claimed sign-in settles all older ones of the same three, so they never come back. Pure.
 */
function uncheckedSignIns(signIns: readonly Activity[], sessionStarts: readonly Activity[], claimed: ReadonlyMap<string, number>): Activity[] {
  const settled = new Set<string>();
  const found: Activity[] = [];
  for (const a of [...signIns].sort((x, y) => (x.at < y.at ? 1 : -1))) {
    const pair = `${a.uid}|${a.asn}|${a.country}`;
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
  const at = new Date(a.at);
  await checkSession({
    uid: a.uid, personKey: a.personKey, loginName: a.loginName, tenants: tenantsOf(user), roles: user['roles'] as Roles | undefined,
    now: at, late: true,
    geo: { country: a.country, asn: a.asn, asnOrg: a.asnOrg }, ip: a.ip, userAgent: a.userAgent, device: '', sessionKey: '', activityKey: a.okey,
    withTrip: true, account: await accountSignals(a.uid, '', at), recentCountries: [], details: { method: a.authMethod },
  });
  // the time of the run: an older one would move lastSeen back
  await rememberNetwork(a.uid, a.asn, '', now.toISOString(), a.country);
}

/** Sweep step: records the password sign-ins of the log, then evaluates the sign-ins that no app session covered, each once. */
export async function checkSignIns(ctx: SweepContext): Promise<void> {
  const geoOf = geoCache();
  const errors = await recordLogEntries(ctx, geoOf);

  const nowMs = ctx.now.getTime();
  const snap = await getFirestore().collection(SecurityActivityCollection).where('at', '>=', new Date(nowMs - LOAD_WINDOW_MS).toISOString()).get();
  const activities = snap.docs.map((d) => ({ ...(d.data() as SecurityActivityModel), okey: d.id }));
  const signIns = activities.filter((a) => {
    const age = nowMs - Date.parse(a.at);
    return a.type === 'signIn' && a.uid !== '' && age >= MIN_AGE_MS && age <= MAX_AGE_MS;
  });
  errors.push(...await addMissingGeo(signIns, ctx.deadline, geoOf));
  const unchecked = uncheckedSignIns(signIns, activities.filter((a) => a.type === 'sessionStart'), await claimedCounts(signIns.map(claimKeyOf)));

  errors.push(...await forEachInTime(unchecked, ctx.deadline, 'checking a sign-in', (a) =>
    withClaim(claimKeyOf(a), 1, () => checkSignIn(a, ctx.now))));
  throwCollected(errors);
}
