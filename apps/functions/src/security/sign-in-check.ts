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
import { networkOf } from './network-of';
import { allInTime, forEachInTime, geoCache, isFromOurServer, reportTruncated, SWEEP_NAME, takeTurns, throwCollected, withClaim } from './sweep-step';
import type { GeoOf, SweepContext } from './sweep-step';

/** a login answer waits at most this long for recordSignIn */
export const RECORD_SIGN_IN_MS = 1_000;

const MINUTE_MS = 60_000;
/** activities read per run: the oldest sign-in checked plus the time a session may start before it */
const LOAD_WINDOW_MS = 45 * MINUTE_MS;
/** younger sign-ins wait for the next run: their session may still start */
const MIN_AGE_MS = 3 * MINUTE_MS;
const MAX_AGE_MS = 35 * MINUTE_MS;
/** a sign-in without country and network waits this long for them; two more runs still see it after that */
const GEO_WAIT_MS = 15 * MINUTE_MS;
/**
 * Our record of a password check (a sign-in of loginWithLoginId, also a blocked one, a step-up) belongs to a log entry when it is this much older or younger. It is
 * written after the password check, the reset of the throttle and the signing of the token: normally within a
 * second or two, at most some 30 s when those are slow. The 5 s before allow for different clocks.
 */
const OWN_RECORD_BEFORE_MS = 5_000;
const OWN_RECORD_AFTER_MS = 30_000;
/**
 * Activities read per type and run, the newest first. One takes at most about 3 KB in memory (the user agent has
 * up to 512 characters): 4 reads x 5000 = 60 MB, freed before the bursts step. 523 accounts make a few hundred
 * sign-ins in 45 minutes. When session starts are left out, a sign-in is rather checked once too often.
 */
const MAX_ACTIVITIES = 5000;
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

/** The users take turns, each with the newest entry per network first: a flood of one user or from one place comes last. Pure. */
function newestFirst(entries: readonly AuthLogEntry[]): AuthLogEntry[] {
  const seen = new Set<string>();
  const first: AuthLogEntry[] = [];
  const rest: AuthLogEntry[] = [];
  for (const e of entries) {
    const key = `${e.uid}|${networkOf(e.ip)}`;
    (seen.has(key) ? rest : first).push(e);
    seen.add(key);
  }
  return takeTurns([...first, ...rest], (e) => e.uid);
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

type Activity = SecurityActivityModel & { okey: string };

/** The newest activities of a type since a time. Index: type, at DESC. More than MAX_ACTIVITIES are reported under `name`. */
async function readActivities(type: 'signIn' | 'sessionStart' | 'stepUp' | 'blockedSignIn', sinceMs: number, name: string, report: SweepContext['report']): Promise<Activity[]> {
  const snap = await getFirestore().collection(SecurityActivityCollection)
    .where('type', '==', type).where('at', '>=', new Date(sinceMs).toISOString()).orderBy('at', 'desc').limit(MAX_ACTIVITIES + 1).get();
  if (snap.docs.length > MAX_ACTIVITIES) reportTruncated(report, name, MAX_ACTIVITIES);
  return snap.docs.slice(0, MAX_ACTIVITIES).map((d) => ({ ...(d.data() as SecurityActivityModel), okey: d.id }));
}

/**
 * The entries that a record of loginWithLoginId (a sign-in or a blocked one) or of a step-up by password (same user, about the same time) proves to be ours. A record
 * excuses one entry only, the nearest: a second sign-in at the same moment is not ours. With `sameNetwork` both must come from one network. Pure.
 */
function provenOurs(entries: readonly AuthLogEntry[], records: readonly Activity[], sameNetwork = false): Set<AuthLogEntry> {
  const recordsOf = new Map<string, Activity[]>();
  for (const r of records) recordsOf.set(r.uid, [...(recordsOf.get(r.uid) ?? []), r]);
  const pairs = entries.flatMap((entry) => (recordsOf.get(entry.uid) ?? []).flatMap((record) => {
    if (sameNetwork && networkOf(record.ip) !== networkOf(entry.ip)) return [];
    const after = Date.parse(record.at) - Date.parse(entry.at);
    return after >= -OWN_RECORD_BEFORE_MS && after <= OWN_RECORD_AFTER_MS ? [{ entry, record, distance: Math.abs(after) }] : [];
  })).sort((a, b) => a.distance - b.distance);
  const ours = new Set<AuthLogEntry>();
  const used = new Set<Activity>();
  for (const { entry, record } of pairs) {
    if (ours.has(entry) || used.has(record)) continue;
    ours.add(entry);
    used.add(record);
  }
  return ours;
}

/**
 * The entries not to record now: those of our own server, which loginWithLoginId or stepUp recorded itself, and those that
 * look like it but have no record yet, while it may still be written. Without a record an older one is a sign-in
 * like any other: the flag that says "proxied" is set by the caller. Never throws.
 */
async function notToRecord(entries: readonly AuthLogEntry[], { now, report }: SweepContext, deadline: number, geoOf: GeoOf): Promise<{ skip: Set<AuthLogEntry>; errors: unknown[] }> {
  const candidates: AuthLogEntry[] = [];
  const errors = await allInTime(entries.filter((e) => e.proxied), deadline, 'looking a network up', async (e) => {
    if (isFromOurServer(e, await geoOf(e.ip))) candidates.push(e);
  });
  if (!candidates.length) return { skip: new Set(), errors };
  try {
    const oldest = Math.min(...candidates.map((e) => Date.parse(e.at)));
    const since = oldest - OWN_RECORD_BEFORE_MS;
    const [signIns, blocked, stepUps] = await Promise.all([
      readActivities('signIn', since, 'ownSignIns', report), readActivities('blockedSignIn', since, 'ownBlockedSignIns', report),
      readActivities('stepUp', since, 'ownStepUps', report),
    ]);
    // a blocked sign-in by Benutzername had the right password: Google logs it as a success, and its event is raised already
    const records = [...[...signIns, ...blocked].filter((a) => a.authMethod === 'loginId'), ...stepUps.filter((a) => a.authMethod === 'password')];
    const ours = provenOurs(candidates, records);
    return { skip: new Set(candidates.filter((e) => ours.has(e) || now.getTime() - Date.parse(e.at) < MIN_AGE_MS)), errors };
  } catch (error) {
    logger.error(`${SWEEP_NAME}: reading our own sign-ins failed (${safeErrorCode(error)})`);
    return { skip: new Set(candidates), errors: [...errors, error] }; // the next run decides
  }
}

/**
 * The entries that beforeSignIn refused: their event is raised already. Google's docs do not say whether the log shows such a
 * sign-in as a success; if it does, it would raise a second event. Never throws: without the refusals nothing is left out.
 */
async function refusedByHook(entries: readonly AuthLogEntry[], { report }: SweepContext): Promise<{ refused: Set<AuthLogEntry>; errors: unknown[] }> {
  if (!entries.length) return { refused: new Set(), errors: [] };
  try {
    const oldest = Math.min(...entries.map((e) => Date.parse(e.at)));
    const blocked = await readActivities('blockedSignIn', oldest - OWN_RECORD_BEFORE_MS, 'refusedSignIns', report);
    return { refused: provenOurs(entries, blocked.filter((a) => a.authMethod === 'password'), true), errors: [] };
  } catch (error) {
    logger.error(`${SWEEP_NAME}: reading the refused sign-ins failed (${safeErrorCode(error)})`);
    return { refused: new Set(), errors: [error] };
  }
}

/**
 * Records the password sign-ins of the log that are not recorded yet, except those of our own server and those beforeSignIn refused.
 * Never throws: what failed is returned, the check goes on.
 */
async function recordLogEntries(ctx: SweepContext, geoOf: GeoOf): Promise<unknown[]> {
  const { signIns, deadline } = ctx;
  const recordDeadline = Math.min(deadline, Date.now() + RECORD_BUDGET_MS);
  let missing: AuthLogEntry[];
  try {
    missing = await notRecorded(newestFirst(signIns.filter((e) => e.outcome === 'ok' && e.uid !== '')));
  } catch (error) {
    logger.error(`${SWEEP_NAME}: reading the recorded sign-ins failed (${safeErrorCode(error)})`);
    return [error];
  }
  const { skip, errors } = await notToRecord(missing, ctx, recordDeadline, geoOf);
  const others = missing.filter((e) => !skip.has(e));
  const { refused, errors: readErrors } = await refusedByHook(others, ctx);
  errors.push(...readErrors, ...await allInTime(others.filter((e) => !refused.has(e)), recordDeadline, 'recording a sign-in', async (e) =>
    writeSignIn({ uid: e.uid, method: 'password', at: e.at, ip: e.ip, userAgent: e.userAgent, id: activityIdOf(e) }, await geoOf(e.ip))));
  return errors;
}

const claimKeyOf = (a: Activity): string => `signin|${a.okey}`;

/** Adds country and network to the sign-ins recorded without them, here and in the stored activity. Never throws. */
function addMissingGeo(signIns: readonly Activity[], deadline: number, geoOf: GeoOf): Promise<unknown[]> {
  const missing = takeTurns(signIns.filter((a) => !a.country && !a.asn), (a) => a.uid);
  const geoDeadline = Date.now() + (deadline - Date.now()) / 2; // the check needs the rest
  return allInTime(missing, geoDeadline, 'adding the network of a sign-in', async (a) => {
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
 * The sign-ins to evaluate, the users in turns, the oldest first (they leave the window first): per user, network and country the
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
  return takeTurns(found.reverse(), (a) => a.uid);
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
  const since = nowMs - LOAD_WINDOW_MS;
  const ageOf = (a: Activity): number => nowMs - Date.parse(a.at);
  const [recorded, sessionStarts] = await Promise.all([
    readActivities('signIn', since, 'signInActivities', ctx.report),
    readActivities('sessionStart', since, 'sessionActivities', ctx.report),
  ]);
  const signIns = recorded.filter((a) => a.uid !== '' && ageOf(a) >= MIN_AGE_MS && ageOf(a) <= MAX_AGE_MS);
  errors.push(...await addMissingGeo(signIns, ctx.deadline, geoOf));
  // without country and network most rules see nothing, and a checked sign-in never comes back: wait for them first
  const ready = signIns.filter((a) => a.country || a.asn || ageOf(a) >= GEO_WAIT_MS);
  const unchecked = uncheckedSignIns(ready, sessionStarts, await claimedCounts(ready.map(claimKeyOf)));

  errors.push(...await forEachInTime(unchecked, ctx.deadline, 'checking a sign-in', (a) =>
    withClaim(claimKeyOf(a), 1, () => checkSignIn(a, ctx.now))));
  throwCollected(errors);
}
