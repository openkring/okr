// Watchdog of the security event detection (spec 1.228 H1): every half hour it reads the health doc
// `security-counters/health` that the sweep and the operator push write, and reports what it finds:
//
// | finding     | condition                                          | event | push | Sentry  |
// | sweepDown   | `sweepAt` (else `watchedSince`) more than 30 min old | yes | yes  | error   |
// | pushFailed  | `pushFailedAt` newer than the failure reported      | yes   | no   | error   |
// | auditDown   | `auditAt` more than 30 min old, see below            | yes   | yes  | error   |
// | overload    | `truncatedAt` newer than the one reported            | yes   | yes  | error   |
// | sweepError  | `sweepError` not empty while `sweepAt` is fresh     | no    | no   | warning |
//
// While the sweep never wrote a valid `sweepAt`, its age counts from `watchedSince`: the time the watchdog
// first found none, stored once. A valid `sweepAt` always wins over it.
//
// auditDown (the audit entries of the Google project no longer arrive, audit-heartbeat.ts) needs all of: SECURITY_CANARY_BUCKET is
// set, an entry arrived before, the sweep is fresh (else sweepDown says it), and its series of heartbeats is older than 30 min too
// (after a break the path needs a moment). Before the first entry it stays silent: the set-up is checked by hand then.
//
// A push cannot announce that pushes fail, and its text would be wrong once they work again, so
// Sentry is the second channel. Each finding is reported at most once per 6 h 15; the window is claimed
// on the health doc (`reported.<finding>`) in a transaction before anything is reported, and freed
// when the event cannot be raised, so that the next run tries again. A failing claim goes to Sentry too.
// Logs and Sentry carry codes and ages only, never an event key, uid, email, login name or IP.
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { HEALTH_RULE_SCORE } from '@okr/security-event-util';
import type { HealthRuleId } from '@okr/security-event-util';
import { SecurityCountersCollection } from '@okr/shared-models';
import { safeErrorCode } from '../_shared/error-code';
import { reportToSentry } from '../srv/sentry';
import { recordActivity } from './activity';
import { isFresh } from './audit-heartbeat';
import { HEALTH_DOC_ID } from './operator-push';
import { raiseAndNotify } from './raise-and-notify';

const NAME = 'securityWatchdog';
const STALE_MS = 30 * 60_000;
/** 15 min longer than the window of the push (6 h by its own clock, a moment after `now`): with 6 h exactly, the
 *  repeated report of an outage would raise its event while the push is still held back */
const WINDOW_MS = (6 * 60 + 15) * 60_000;

type Finding = HealthRuleId | 'sweepError';

interface Plan {
  finding: Finding;
  /** subject of the event; absent: no event */
  subject?: string;
  push: boolean;
  message: string;
  level: 'error' | 'warning';
  extra: Record<string, unknown>;
}

interface Reported {
  [finding: string]: string | undefined;
}

const healthRef = () => getFirestore().collection(SecurityCountersCollection).doc(HEALTH_DOC_ID);

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const minutesSince = (iso: string, now: Date): number => Math.floor((now.getTime() - Date.parse(iso)) / 60_000);
const isTime = (iso: string): boolean => !Number.isNaN(Date.parse(iso));

/** Findings about a single moment: the field of the health doc, also kept in `reported`, so that the same moment is never reported twice. */
const MOMENT_FIELDS: Partial<Record<Finding, string>> = { pushFailed: 'pushFailedAt', overload: 'truncatedAt' };

/** True when the finding was reported less than 6 h 15 ago, or this very moment was reported before. */
function isHeld(finding: Finding, reported: Reported, health: Record<string, unknown>, now: Date): boolean {
  const last = text(reported[finding]);
  if (last && now.getTime() - Date.parse(last) < WINDOW_MS) return true;
  const field = MOMENT_FIELDS[finding];
  if (!field) return false;
  const seen = text(reported[field]);
  return seen !== '' && text(health[field]) <= seen;
}

function plansOf(health: Record<string, unknown>, now: Date): Plan[] {
  const plans: Plan[] = [];
  const sweepAt = text(health['sweepAt']);
  const hasSweep = isTime(sweepAt);
  const sweepFresh = hasSweep && now.getTime() - Date.parse(sweepAt) <= STALE_MS;
  const aliveAt = hasSweep ? sweepAt : text(health['watchedSince']);
  if (isTime(aliveAt) && now.getTime() - Date.parse(aliveAt) > STALE_MS) {
    const age = minutesSince(aliveAt, now);
    plans.push({
      finding: 'sweepDown', subject: 'securitySweep', push: true, level: 'error',
      message: hasSweep ? 'Security watchdog: the security sweep stopped running' : 'Security watchdog: the security sweep has not run yet',
      extra: hasSweep ? { sweepAgeMinutes: age } : { watchedMinutes: age },
    });
  }
  const auditAt = text(health['auditAt']);
  const heartbeatFrom = text(health['heartbeatFrom']);
  if ((process.env['SECURITY_CANARY_BUCKET'] ?? '').trim() && sweepFresh && isTime(auditAt) && !isFresh(auditAt, now)
    && isTime(heartbeatFrom) && !isFresh(heartbeatFrom, now)) {
    plans.push({
      finding: 'auditDown', subject: 'securityAudit', push: true, level: 'error',
      message: 'Security watchdog: the audit log entries of the project no longer arrive',
      extra: { auditAgeMinutes: minutesSince(auditAt, now) },
    });
  }
  const pushFailedAt = text(health['pushFailedAt']);
  if (isTime(pushFailedAt)) {
    plans.push({
      finding: 'pushFailed', subject: 'operatorPush', push: false, level: 'error',
      message: 'Security watchdog: an operator push could not be delivered',
      extra: { pushFailedAgeMinutes: minutesSince(pushFailedAt, now) },
    });
  }
  const truncatedAt = text(health['truncatedAt']);
  if (isTime(truncatedAt)) {
    plans.push({
      finding: 'overload', subject: 'securitySweepOverload', push: true, level: 'error',
      message: 'Security watchdog: the security sweep could not read everything',
      extra: { truncatedAgeMinutes: minutesSince(truncatedAt, now) },
    });
  }
  const sweepError = text(health['sweepError']);
  if (sweepFresh && sweepError !== '') {
    plans.push({
      finding: 'sweepError', push: false, level: 'warning',
      message: 'Security watchdog: the security sweep ran with errors',
      extra: { sweepError, sweepAgeMinutes: minutesSince(sweepAt, now) },
    });
  }
  return plans;
}

/** The health doc; without a valid `sweepAt` it gets `watchedSince` first, unless it has one. */
async function healthWatchedSince(nowIso: string): Promise<Record<string, unknown>> {
  return getFirestore().runTransaction(async (tx) => {
    const health = ((await tx.get(healthRef())).data() ?? {}) as Record<string, unknown>;
    if (isTime(text(health['sweepAt'])) || isTime(text(health['watchedSince']))) return health;
    tx.set(healthRef(), { watchedSince: nowIso }, { merge: true });
    return { ...health, watchedSince: nowIso };
  });
}

interface Claim {
  /** what `reported` held before: restored when the report fails */
  before: Reported;
}

/** Claims the window of a finding on the health doc; undefined when it is held or no longer applies. */
async function claim(finding: Finding, nowIso: string): Promise<Claim | undefined> {
  const ref = healthRef();
  return getFirestore().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const health = (snap.data() ?? {}) as Record<string, unknown>;
    const reported = (health['reported'] ?? {}) as Reported;
    const now = new Date(nowIso);
    if (!plansOf(health, now).some((p) => p.finding === finding) || isHeld(finding, reported, health, now)) return undefined;
    const patch: Reported = { [finding]: nowIso };
    const before: Reported = { [finding]: text(reported[finding]) };
    const field = MOMENT_FIELDS[finding];
    if (field) {
      patch[field] = text(health[field]);
      before[field] = text(reported[field]);
    }
    tx.set(ref, { reported: patch }, { merge: true });
    return { before };
  });
}

/** Frees the window claimed at `nowIso`, but only while it is still ours. */
async function release(finding: Finding, nowIso: string, { before }: Claim): Promise<void> {
  const ref = healthRef();
  await getFirestore().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (text((snap.get('reported') as Reported | undefined)?.[finding]) === nowIso) tx.set(ref, { reported: before }, { merge: true });
  });
}

async function raise(plan: Plan & { subject: string }, now: Date): Promise<void> {
  const type = 'detectionDown';
  const activityKey = await recordActivity({
    type, tenants: ['system'], at: now.toISOString(), functionName: NAME, details: { finding: plan.finding },
  });
  await raiseAndNotify({
    type, tenants: ['system'], subject: plan.subject, rules: [plan.finding], score: HEALTH_RULE_SCORE, activityKey, fields: { details: { finding: plan.finding } }, at: now,
  }, { push: plan.push });
}

/** A claim that fails leaves the finding unreported: say so in Sentry. Best effort, never throws. */
async function reportClaimFailed(finding: Finding, error: unknown): Promise<void> {
  try {
    await reportToSentry({
      message: 'Security watchdog: a finding could not be claimed', level: 'error',
      tags: { finding, code: safeErrorCode(error) }, fingerprint: [NAME, 'claim', finding],
    });
  } catch (sentryError) {
    logger.error(`${NAME}: reporting to Sentry failed (${safeErrorCode(sentryError)})`);
  }
}

/** One run. Throws after all findings were handled when raising an event failed (its window is free again). */
export async function runSecurityWatchdog(now: Date): Promise<void> {
  const nowIso = now.toISOString();
  const errors: unknown[] = [];
  let health = ((await healthRef().get()).data() ?? {}) as Record<string, unknown>;
  if (!isTime(text(health['sweepAt'])) && !isTime(text(health['watchedSince']))) {
    try {
      health = await healthWatchedSince(nowIso);
    } catch (error) { // the next run notes it; the other findings go on
      logger.error(`${NAME}: the start of the watch was not stored (${safeErrorCode(error)})`);
      errors.push(error);
    }
  }
  for (const plan of plansOf(health, now)) {
    let claimed: Claim | undefined;
    try {
      claimed = await claim(plan.finding, nowIso);
    } catch (error) {
      logger.error(`${NAME}: claiming ${plan.finding} failed (${safeErrorCode(error)})`);
      errors.push(error);
      await reportClaimFailed(plan.finding, error);
    }
    if (!claimed) continue;
    try {
      let failure: unknown;
      if (plan.subject) {
        try {
          await raise({ ...plan, subject: plan.subject }, now);
        } catch (error) {
          failure = error;
          logger.error(`${NAME}: raising ${plan.finding} failed (${safeErrorCode(error)})`);
        }
      }
      await reportToSentry({
        message: plan.message, level: plan.level, tags: { finding: plan.finding }, extra: plan.extra, fingerprint: [NAME, plan.finding],
      });
      if (failure !== undefined) {
        errors.push(failure);
        await release(plan.finding, nowIso, claimed);
      }
    } catch (error) {
      logger.error(`${NAME}: ${plan.finding} failed (${safeErrorCode(error)})`);
      errors.push(error);
    }
  }
  if (errors.length) throw errors[0];
}
