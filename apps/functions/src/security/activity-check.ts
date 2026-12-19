// The core of the activity checks (spec 1.228 §4.4–4.7): load what is known about the actor, record the
// activity, let the caller's rules decide and raise the finding. Every server hook and the logActivity
// callable go through `checkActivity`; it awaits at most ACTIVITY_CHECK_BUDGET_MS and never throws, so a
// broken log never changes the answer of the action it logs.
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { TAKEOVER_EVENT_TYPES } from '@okr/security-event-util';
import { SecurityActivityCollection, SecurityEventCollection, UserCollection } from '@okr/shared-models';
import type { Roles, SecurityActivityModel, SecurityEventModel, SecurityEventType } from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import { safeErrorCode } from '../_shared/error-code';
import { recordActivity } from './activity';
import type { ActivityInput } from './activity';
import { EMPTY_GEO, geoLookup } from './geo';
import type { Geo } from './geo';
import type { RaiseEventInput } from './events';
import { raiseAndNotify } from './raise-and-notify';
import { allowedCountriesOf, isPrivilegedRoles } from './session-signals';

/** a server hook waits at most this long for the check */
export const ACTIVITY_CHECK_BUDGET_MS = 2000;
/** activities of the actor the rules look back on */
const ACTIVITY_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;
export const ACTIVITY_LIMIT = 500;
/** events of the actor that make a takeover suspect */
const EVENT_WINDOW_MS = 24 * 60 * 60 * 1000;
const EVENT_LIMIT = 50;
/** the geo lookup waits at most this long (a cold instance may wait 5 s for the databases), so the record lands in the budget */
export const GEO_BUDGET_MS = 1000;
/** severities of at least `low` */
const TAKEOVER_SEVERITIES: readonly string[] = ['low', 'medium', 'high'];
/** activity types whose `count` (rows, deleted docs) goes onto the event */
const COUNTED_TYPES: readonly string[] = ['export', 'delete'];

export interface ActorContext {
  uid: string;
  personKey: string;
  privileged: boolean;
  ip: string;
  country: string;
  asn: number;
  asnOrg: string;
  /** null when the country is unknown (or there is no uid) */
  countryAllowed: boolean | null;
  /** an open or handled (not falsePositive) takeover event of at least `low` in the last 24 h */
  takeoverWithin24h: boolean;
  /** the actor's last 90 days, newest first, at most 500 (before this one) */
  activities: SecurityActivityModel[];
  /** false when users/{uid} does not exist; absent without a uid or when the read failed */
  userExists?: boolean;
}

export interface Decision {
  type: SecurityEventType;
  rules: string[];
  score: number;
  raise: boolean;
  /** added to the raised event's details (not to the activity, recorded before the decision) */
  details?: Record<string, string>;
}

/** An activity to check: `count` (rows, deleted docs) goes onto the event only and is not stored on the activity. */
export type CheckedActivity = ActivityInput & { count?: number };

/**
 * The value of `promise`, or undefined when it does not settle within `ms`. A rejection within `ms` rejects
 * (pass a promise that catches its own failure to never throw). The timer is always cleared.
 */
export async function withinBudget<T>(promise: Promise<T>, ms = ACTIVITY_CHECK_BUDGET_MS): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ms); });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** The value of `read`, or `fallback` when it fails (only the error code is logged). */
async function orElse<T>(what: string, fallback: T, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    logger.warn(`activity check: ${what} failed (${safeErrorCode(error)})`);
    return fallback;
  }
}

async function userOf(uid: string): Promise<{ personKey: string; roles: Roles | undefined; exists?: boolean }> {
  const snap = await getFirestore().collection(UserCollection).doc(uid).get();
  return { personKey: String(snap.get('personKey') ?? ''), roles: snap.get('roles') as Roles | undefined, exists: snap.exists };
}

async function activitiesOf(uid: string, now: Date): Promise<SecurityActivityModel[]> {
  const since = new Date(now.getTime() - ACTIVITY_WINDOW_MS).toISOString();
  const snap = await getFirestore().collection(SecurityActivityCollection)
    .where('uid', '==', uid).where('at', '>=', since)
    .orderBy('at', 'desc').limit(ACTIVITY_LIMIT).get();
  return snap.docs.map((d) => ({ ...(d.data() as SecurityActivityModel), okey: d.id }));
}

/** The newest activities (at most 500) of one type of `uid` in the `sinceMs` before `now`, newest first. Index: uid, type, at DESC. */
export async function recentActivitiesOf(uid: string, type: string, sinceMs: number, now: Date): Promise<SecurityActivityModel[]> {
  const snap = await getFirestore().collection(SecurityActivityCollection)
    .where('uid', '==', uid).where('type', '==', type).where('at', '>=', new Date(now.getTime() - sinceMs).toISOString())
    .orderBy('at', 'desc').limit(ACTIVITY_LIMIT).get();
  return snap.docs.map((d) => ({ ...(d.data() as SecurityActivityModel), okey: d.id }));
}

/**
 * An open or handled (not falsePositive) takeover event of at least `low` of `uid` in the 24 h before `now`
 * (at most 50 events read). Throws when the read fails: callers bound it and fall back to false.
 */
export async function takeoverWithin24hOf(uid: string, now: Date): Promise<boolean> {
  const since = zurichStoreDateTime(new Date(now.getTime() - EVENT_WINDOW_MS));
  const snap = await getFirestore().collection(SecurityEventCollection)
    .where('uid', '==', uid).where('createdAt', '>=', since)
    .orderBy('createdAt', 'desc').limit(EVENT_LIMIT).get();
  return snap.docs.some((d) => {
    const e = d.data() as Partial<SecurityEventModel>;
    return e.status !== 'falsePositive' && TAKEOVER_SEVERITIES.includes(e.severity ?? '')
      && !!e.type && TAKEOVER_EVENT_TYPES.includes(e.type);
  });
}

/** `geoLookup` bounded by `ms` (default GEO_BUDGET_MS); a timeout or failure gives EMPTY_GEO. Never throws. */
export async function boundedGeo(ip: string, ms = GEO_BUDGET_MS): Promise<Geo> {
  if (!ip || ip === 'unknown') return EMPTY_GEO;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Geo>((resolve) => { timer = setTimeout(() => resolve(EMPTY_GEO), ms); });
  try {
    return await Promise.race([geoLookup(ip).catch(() => EMPTY_GEO), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What is known about the actor at `now`. Without a uid nothing is read (geo only). A read that fails counts
 * as empty. `knownGeo`, when given, is the lookup of `ip` done already. With `needsHistory` false the actor's
 * past activities and events are not read (`activities` is empty, `takeoverWithin24h` false); the users doc,
 * the allowed countries and the geo still are. The geo lookup waits at most `geoMs`. Never throws.
 */
export async function loadActorContext(
  uid: string, tenantId: string, ip: string, now: Date, knownGeo?: Geo, needsHistory = true, geoMs = GEO_BUDGET_MS,
): Promise<ActorContext> {
  const geoP = knownGeo ? Promise.resolve(knownGeo) : boundedGeo(ip, geoMs);
  if (!uid) {
    const geo = await geoP;
    return { uid: '', personKey: '', privileged: false, ip, ...geo, countryAllowed: null, takeoverWithin24h: false, activities: [] };
  }
  const [geo, allowed, user, activities, takeoverWithin24h] = await Promise.all([
    geoP,
    orElse('reading the allowed countries', null, () => allowedCountriesOf(tenantId)),
    orElse('reading the user', { personKey: '', roles: undefined }, () => userOf(uid)),
    needsHistory ? orElse('reading the activities', [], () => activitiesOf(uid, now)) : Promise.resolve([]),
    needsHistory ? orElse('reading the events', false, () => takeoverWithin24hOf(uid, now)) : Promise.resolve(false),
  ]);
  return {
    uid,
    personKey: user.personKey,
    privileged: isPrivilegedRoles(user.roles),
    ip,
    ...geo,
    countryAllowed: geo.country && allowed ? allowed.includes(geo.country) : null,
    takeoverWithin24h,
    activities,
    ...(user.exists !== undefined ? { userExists: user.exists } : {}),
  };
}

/** Activities of `type` in `acts` since `now - sinceMs` (that match `pred`). The current one is not in `acts`. Pure. */
export const countSince = (
  acts: readonly SecurityActivityModel[], type: string, sinceMs: number, now: Date,
  pred?: (a: SecurityActivityModel) => boolean,
): number => {
  const from = now.getTime() - sinceMs;
  return acts.filter((a) => a.type === type && Date.parse(a.at) >= from && (!pred || pred(a))).length;
};

/** Judges an activity against the actor's context; may be async (e.g. to read the known networks). */
export type Decide = (ctx: ActorContext) => Decision | Promise<Decision>;

/** How `checkActivity` stores the activity. */
export interface CheckOptions {
  /** record under this id, once: an existing doc (a repeat) is neither recorded nor judged */
  id?: string;
  /** the activity is stored already under this key: judge (and raise) only, record nothing */
  recordedKey?: string;
  /** the geo lookup of `ip`, when the caller has done it already */
  geo?: Geo;
  /** called instead of recording when `id` is taken (a repeat, or a parallel first call that won the create) */
  onIdTaken?: () => Promise<void>;
  /**
   * false when `decide` reads neither `ctx.activities` nor `ctx.takeoverWithin24h` (a non-pii export): the
   * actor's 90-day activities and 24-h events are then not loaded. Default true.
   */
  needsHistory?: boolean;
  /** waits this long for the check, and for the geo lookup in it, instead of ACTIVITY_CHECK_BUDGET_MS and GEO_BUDGET_MS */
  budgetMs?: number;
  /** raises the finding instead of `raiseAndNotify` (a caller that tries again) */
  raise?: (input: RaiseEventInput) => Promise<void>;
  /** judge and raise also when the activity could not be recorded (default: a failed write ends the check) */
  raiseUnrecorded?: boolean;
}

/** Runs a Firestore step of the recording; with `raiseUnrecorded` a failure is logged and gives `fallback`. */
const recordStep = <T>(opts: CheckOptions, fallback: T, step: () => Promise<T>): Promise<T> =>
  opts.raiseUnrecorded ? orElse('recording the activity', fallback, step) : step();

async function runCheck(a: CheckedActivity, ip: string, decide: Decide, opts: CheckOptions): Promise<void> {
  const { count, ...activity } = a;
  const uid = activity.uid ?? '';
  const { id, recordedKey } = opts;
  // a claimed id that exists already is a repeat: one read, then the caller's repeat handling
  if (id && !recordedKey && await recordStep(opts, false, async () =>
    (await getFirestore().collection(SecurityActivityCollection).doc(id).get()).exists)) {
    await opts.onIdTaken?.();
    return;
  }
  const loaded = await loadActorContext(uid, activity.tenants[0] ?? '', ip, new Date(), opts.geo, opts.needsHistory ?? true, opts.budgetMs);
  const ctx: ActorContext = { ...loaded, personKey: activity.personKey || loaded.personKey };
  const activityKey = recordedKey ?? await recordStep(opts, id ?? '', () => recordActivity({
    ...activity, personKey: ctx.personKey, ip, country: ctx.country, asn: ctx.asn, asnOrg: ctx.asnOrg,
  }, id));
  if (id && !activityKey) { // lost the race for the id to a parallel call
    await opts.onIdTaken?.();
    return;
  }
  const decision = await decide(ctx);
  // an anonymous actor is never raised here: an empty subject would share one dedupe key across all of them
  if (!decision.raise || !uid) return;
  const input: RaiseEventInput = {
    type: decision.type,
    tenants: activity.tenants,
    subject: uid,
    rules: decision.rules,
    score: decision.score,
    activityKey,
    fields: {
      uid, personKey: ctx.personKey, ip, country: ctx.country, asn: ctx.asn, asnOrg: ctx.asnOrg, userAgent: activity.userAgent ?? '',
      details: {
        ...activity.details, ...(activity.impersonatedBy ? { impersonatedBy: activity.impersonatedBy } : {}), ...decision.details,
      },
    },
    ...(COUNTED_TYPES.includes(activity.type) && count !== undefined ? { count } : {}),
  };
  await (opts.raise ?? raiseAndNotify)(input);
}

/**
 * Records the activity (with the country and network of `ip`), lets `decide` judge it against the actor's
 * context and raises the event it asks for (only for an activity with a uid; without one it is recorded only).
 * The windows of the context are relative to the wall-clock time of the check, not to `a.at`. Resolves after at most ACTIVITY_CHECK_BUDGET_MS (or `opts.budgetMs`) and never throws;
 * a failure is logged without the IP.
 *
 * With `opts.id` the activity is recorded under that id, once: when the doc exists already (a repeat), nothing
 * is loaded, recorded, decided or raised. With `opts.recordedKey` the stored activity is judged again and
 * nothing is recorded (its doc is in `ctx.activities`).
 */
export async function checkActivity(a: CheckedActivity, ip: string, decide: Decide, opts: CheckOptions = {}): Promise<void> {
  const work = runCheck(a, ip, decide, opts).then(
    () => 'done' as const,
    (error: unknown) => { logger.warn(`activity check: ${a.type} failed (${safeErrorCode(error)})`); return 'done' as const; },
  );
  const ms = opts.budgetMs ?? ACTIVITY_CHECK_BUDGET_MS;
  if (await withinBudget(work, ms) === undefined) logger.warn(`activity check: ${a.type} not done within ${ms} ms`);
}
