// The session rules (spec 1.228 §5 R1-R10) applied to one session or sign-in: collects the signals,
// raises the event and pushes it. Shared by registerSession and the sweep's check of sign-ins that
// no app session covered (sign-in-check.ts).
import { getAuth } from 'firebase-admin/auth';
import type { UserRecord } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import {
  AppConfigCollection, SessionCollection, TRACKER_TRIP_TYPE, TripCollection,
} from '@okr/shared-models';
import type { Roles, SecurityConfig, SecurityEventType, TripModel } from '@okr/shared-models';
import { DEFAULT_ALLOWED_COUNTRIES, evaluateSessionRules, PASSWORD_RESET_WINDOW_MS } from '@okr/security-event-util';
import type { RuleResult, SessionRuleId, SessionSignals } from '@okr/security-event-util';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import { isTripOpen } from '@okr/trip-util';
import { safeErrorCode } from '../_shared/error-code';
import { lastAttemptAt } from './counters';
import type { Geo } from './geo';
import { loadKnownNetworks } from './known-networks';
import { raiseAndNotify } from './raise-and-notify';

/** a session not seen for this long is not «active» for the parallel rule (the orphan cleanup closes it at 30 min) */
const ACTIVE_WINDOW_MS = 30 * 60 * 1000;
/** the travel rule looks back this far (R2) */
const RECENT_WINDOW_MS = 2 * 60 * 60 * 1000;
/** a password reset follows its request within this time (R9) */
const RESET_REQUEST_WINDOW_MS = 3 * 60 * 60 * 1000;
/** only an account of at least this age can be dormant (R10) */
const DORMANT_MIN_AGE_MS = 180 * 24 * 60 * 60 * 1000;
/**
 * An account without a session for this long is unused (R10). Not longer than the sessions are kept: the nightly
 * logRetention deletes them 3 months after their start, so a session older than that cannot be found.
 */
export const DORMANT_UNUSED_MS = 90 * 24 * 60 * 60 * 1000;

/*-------------------------------- time --------------------------------*/

/** `yyyyMMddHHmmss` read as if it were UTC, in ms; NaN when malformed. Pure. */
function storeDateTimeAsUtc(sdt: string): number {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(sdt);
  if (!m) return NaN;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
}

/** A Zurich wall-clock StoreDateTime as an ISO UTC instant, or '' when malformed. Pure. */
export function zurichStoreDateTimeToIso(sdt: string): string {
  const asUtc = storeDateTimeAsUtc(sdt);
  if (Number.isNaN(asUtc)) return '';
  const offset = (t: number): number => storeDateTimeAsUtc(zurichStoreDateTime(new Date(t))) - Math.floor(t / 1000) * 1000;
  let t = asUtc - offset(asUtc);
  t = asUtc - offset(t); // the second pass settles a DST boundary between the guess and the answer
  return new Date(t).toISOString();
}

/** The start of a trip (Zurich `startDate` + `startTime` 'HH:mm' or legacy 'HHmm') as ISO UTC, or ''. Pure. */
export function tripStartIso(trip: Pick<TripModel, 'startDate' | 'startTime'>): string {
  const time = (trip.startTime ?? '').replace(/\D/g, '').padStart(4, '0').slice(0, 4);
  return zurichStoreDateTimeToIso(`${trip.startDate ?? ''}${time}00`);
}

/*-------------------------------- rules --------------------------------*/

/**
 * The event type of a rule result: the strongest finding names it. A new network, new device or VPN/hosting
 * address alone is `newDevicePrivileged` for a privileged user and `unusualSession` for anyone else. Pure.
 */
export function sessionEventType(rules: readonly SessionRuleId[], isPrivileged: boolean): SecurityEventType {
  if (rules.includes('foreign')) return 'signInForeign';
  if (rules.includes('travel')) return 'impossibleTravel';
  if (rules.includes('rowing')) return 'signInWhileRowing';
  if (rules.includes('parallel')) return 'parallelSessions';
  return isPrivileged ? 'newDevicePrivileged' : 'unusualSession';
}

/** admin, privileged or an accounting role (R5). Pure. */
export function isPrivilegedRoles(roles: Roles | undefined): boolean {
  return !!(roles?.admin || roles?.privileged || roles?.treasurer || roles?.auditor);
}

/** Upper bound of the 'open' state prefix range: 'open' followed by U+F8FF, the highest private-use code point. */
const OPEN_STATE_END = 'open\uf8ff';

/** Start of the person's latest open Logbuch trip of these tenants (participant or cox), or null. Index-free query. */
async function openTripStartedAt(tenants: readonly string[], personKey: string): Promise<string | null> {
  if (!personKey) return null;
  const snap = await getFirestore().collection(TripCollection).where('state', '>=', 'open').where('state', '<', OPEN_STATE_END).get();
  const starts = snap.docs
    .map((d) => d.data() as TripModel)
    .filter((t) => isTripOpen(t) && t.type !== TRACKER_TRIP_TYPE && !t.isArchived && !t.deletedAt && (t.tenants ?? []).some((id) => tenants.includes(id)))
    .filter((t) => (t.participants ?? []).some((p) => p?.key === personKey) || t.cox?.key === personKey)
    .map(tripStartIso)
    .filter((iso) => iso !== '')
    .sort();
  return starts.length ? starts[starts.length - 1] : null; // the latest open trip
}

export interface SessionDoc {
  userKey?: string;
  endedBy?: string;
  country?: string;
  asn?: number;
  isActive?: boolean;
  startedAt?: string;
  lastSeenAt?: string;
  tenants?: string[];
}

/**
 * This user's other sessions seen in the 2 h before `now`: one per-uid query (index sessions: userKey ASC, lastSeenAt ASC).
 * `late`: `now` lies in the past. A session started after it does not count, and one still seen after it was there at `now`.
 */
async function otherSessionsOf(
  uid: string, sessionKey: string, now: Date, late = false,
): Promise<{ active: { country: string; asn: number }[]; recent: { country: string; at: string }[] }> {
  const since = zurichStoreDateTime(new Date(now.getTime() - RECENT_WINDOW_MS));
  const activeSince = zurichStoreDateTime(new Date(now.getTime() - ACTIVE_WINDOW_MS));
  const nowSdt = zurichStoreDateTime(now);
  const seenAt = (s: SessionDoc): string => {
    const at = s.lastSeenAt ?? '';
    return late && at > nowSdt ? nowSdt : at;
  };
  const snap = await getFirestore().collection(SessionCollection).where('userKey', '==', uid).where('lastSeenAt', '>=', since).get();
  const mine = snap.docs
    .filter((d) => d.id !== sessionKey)
    .map((d) => d.data() as SessionDoc)
    .filter((s) => !late || (s.startedAt ?? '') <= nowSdt);
  return {
    active: mine
      .filter((s) => s.isActive === true && seenAt(s) >= activeSince)
      .map((s) => ({ country: s.country ?? '', asn: s.asn ?? 0 })),
    recent: mine
      .filter((s) => !!s.country)
      .map((s) => ({ country: s.country ?? '', at: zurichStoreDateTimeToIso(seenAt(s)) }))
      .filter((r) => r.at !== ''),
  };
}

/*-------------------------------- account --------------------------------*/

/** What the account itself tells about a new session or sign-in (R9, R10). */
export type AccountSignals = Pick<SessionSignals, 'passwordResetAt' | 'isDormant'>;

export const NO_ACCOUNT_SIGNALS: Readonly<AccountSignals> = { passwordResetAt: null, isDormant: false };

/**
 * The time from which the account's tokens are valid, when a password reset moved it. A forced logout
 * moves it too: only a reset request shortly before it proves the reset. Null without reading the
 * requests when it lies outside the window of the rule, as it does for almost every session.
 */
async function passwordResetAtOf(uid: string, now: Date, record: UserRecord): Promise<string | null> {
  const validAfter = new Date(record.tokensValidAfterTime ?? '');
  const age = now.getTime() - validAfter.getTime();
  if (!(age >= 0 && age <= PASSWORD_RESET_WINDOW_MS)) return null; // NaN without a valid time
  const requestedAt = await lastAttemptAt('resetRequested', uid, validAfter, 4);
  if (!requestedAt || validAfter.getTime() - Date.parse(requestedAt) > RESET_REQUEST_WINDOW_MS) return null;
  return validAfter.toISOString();
}

/** True for an account of at least 180 days without another session in the 90 days before `now`. */
async function isDormantAccount(uid: string, sessionKey: string, now: Date, record: UserRecord): Promise<boolean> {
  const createdAt = Date.parse(record.metadata.creationTime);
  if (Number.isNaN(createdAt) || now.getTime() - createdAt < DORMANT_MIN_AGE_MS) return false;
  const nowSdt = zurichStoreDateTime(now);
  const since = zurichStoreDateTime(new Date(now.getTime() - DORMANT_UNUSED_MS));
  // those seen longest ago come first, so sessions started after `now` do not crowd out the earlier ones
  const snap = await getFirestore().collection(SessionCollection)
    .where('userKey', '==', uid).where('lastSeenAt', '>=', since)
    .orderBy('lastSeenAt', 'asc').limit(5).get();
  return !snap.docs.some((d) => d.id !== sessionKey && ((d.data() as SessionDoc).startedAt ?? '') < nowSdt);
}

/** The value of `read`, or `fallback` when it fails (only the error code is logged). */
async function orElse<T>(what: string, fallback: T, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    logger.warn(`session signals: ${what} failed (${safeErrorCode(error)})`);
    return fallback;
  }
}

/**
 * Password reset and long disuse of an account, relative to `now`. Never throws: a signal that cannot be
 * read counts as absent. `record` saves the Auth lookup when the caller already has it.
 */
export async function accountSignals(uid: string, sessionKey: string, now: Date, record?: UserRecord): Promise<AccountSignals> {
  const user = record ?? await orElse('the account lookup', undefined, () => getAuth().getUser(uid));
  if (!user) return NO_ACCOUNT_SIGNALS;
  const [passwordResetAt, isDormant] = await Promise.all([
    orElse('reading the reset requests', null, () => passwordResetAtOf(uid, now, user)),
    orElse('reading the earlier sessions', false, () => isDormantAccount(uid, sessionKey, now, user)),
  ]);
  return { passwordResetAt, isDormant };
}

/*-------------------------------- check --------------------------------*/

export interface SessionCheck {
  uid: string;
  personKey: string;
  loginName: string;
  /** tenants of the event; the first one decides the allowed countries, an open trip counts in any of them */
  tenants: string[];
  roles: Roles | undefined;
  /** time of the session or sign-in: every window of the rules is relative to it */
  now: Date;
  /** the check runs some time after `now` (the sweep) */
  late?: boolean;
  geo: Geo;
  ip: string;
  userAgent: string;
  /** '' when unknown */
  device: string;
  /** the session being checked, '' for a sign-in without one */
  sessionKey: string;
  activityKey: string;
  withTrip: boolean;
  /** NO_ACCOUNT_SIGNALS for a heartbeat: they concern a new session or sign-in only */
  account: AccountSignals;
  /** further countries this user was seen in, besides those of the other sessions */
  recentCountries: { country: string; at: string }[];
  /** of the event */
  details: Record<string, string>;
}

/**
 * The countries a sign-in may come from by these settings, else the defaults. The setting is typed by hand in the console: case
 * and spaces do not matter, and what is not two letters is dropped. Pure.
 */
export function allowedCountriesIn(security: SecurityConfig | undefined): readonly string[] {
  const entries: unknown = security?.allowedCountries;
  const valid = (Array.isArray(entries) ? entries : [])
    .map((entry: unknown) => String(entry ?? '').trim().toUpperCase())
    .filter((code) => /^[A-Z]{2}$/.test(code));
  return valid.length ? valid : DEFAULT_ALLOWED_COUNTRIES;
}

/** The countries a sign-in of the tenant may come from: `app-config/{tenantId}.security.allowedCountries`, else the defaults. */
export async function allowedCountriesOf(tenantId: string | undefined): Promise<readonly string[]> {
  if (!tenantId) return DEFAULT_ALLOWED_COUNTRIES;
  const config = await getFirestore().collection(AppConfigCollection).doc(tenantId).get();
  return allowedCountriesIn(config.get('security') as SecurityConfig | undefined);
}

/**
 * Evaluates the session rules (§5 R1-R10) for a session or sign-in; a finding is raised and pushed.
 * The caller remembers the network afterwards, so that the current one still counts as new here.
 */
export async function checkSession(c: SessionCheck): Promise<void> {
  const nowIso = c.now.toISOString();
  const allowedCountries = await allowedCountriesOf(c.tenants[0]);
  const [knownNets, others, tripStart] = await Promise.all([
    loadKnownNetworks(c.uid, nowIso),
    otherSessionsOf(c.uid, c.sessionKey, c.now, c.late),
    c.withTrip ? openTripStartedAt(c.tenants, c.personKey) : Promise.resolve(null),
  ]);
  const isPrivileged = isPrivilegedRoles(c.roles);
  const signals: SessionSignals = {
    now: nowIso,
    country: c.geo.country,
    asn: c.geo.asn,
    deviceFingerprint: c.device,
    allowedCountries,
    knownAsns: knownNets.asns,
    knownDevices: knownNets.devices,
    isPrivileged,
    openTripStartedAt: tripStart,
    otherActiveSessions: others.active,
    recentCountries: [...others.recent, ...c.recentCountries],
    ...c.account,
  };
  const result: RuleResult<SessionRuleId> = evaluateSessionRules(signals);
  if (result.score <= 0) return;

  // spec §4.1 step 3: an event whenever a rule scored (info included — logged, no push below the threshold)
  await raiseAndNotify({
    type: sessionEventType(result.rules, isPrivileged),
    tenants: c.tenants,
    subject: c.uid,
    rules: result.rules,
    score: result.score,
    activityKey: c.activityKey,
    fields: {
      uid: c.uid, personKey: c.personKey, loginName: c.loginName, ip: c.ip, country: c.geo.country, asn: c.geo.asn, asnOrg: c.geo.asnOrg,
      userAgent: c.userAgent, details: { ...c.details, ...(tripStart ? { tripStartedAt: tripStart } : {}) },
    },
    ...(c.late ? { at: c.now } : {}),
  });
}
