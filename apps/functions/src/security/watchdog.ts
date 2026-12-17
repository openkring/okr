// Watchdog of the security event detection (spec 1.228 H1): every half hour it reads the health doc
// `security-counters/health` that the sweep and the operator push write, and reports what it finds:
//
// | finding     | condition                                        | event | push | Sentry  |
// | sweepDown   | `sweepAt` more than 30 min old                    | yes   | yes  | error   |
// | pushFailed  | `pushFailedAt` newer than the failure reported    | yes   | no   | error   |
// | sweepError  | `sweepError` not empty while `sweepAt` is fresh   | no    | no   | warning |
//
// A push cannot announce that pushes fail, and its text would be wrong once they work again, so
// Sentry is the second channel. Each finding is reported at most once per 6 h; the window is claimed
// on the health doc (`reported.<finding>`) in a transaction before anything is reported, and freed
// when the event cannot be raised, so that the next run tries again.
// Logs and Sentry carry codes and ages only, never an event key, uid, email, login name or IP.
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { HEALTH_RULE_SCORE } from '@okr/security-event-util';
import type { HealthRuleId } from '@okr/security-event-util';
import { SecurityCountersCollection, SecurityEventCollection } from '@okr/shared-models';
import type { SecurityEventModel } from '@okr/shared-models';
import { safeErrorCode } from '../_shared/error-code';
import { reportToSentry } from '../srv/sentry';
import { recordActivity } from './activity';
import { raiseEvent } from './events';
import { HEALTH_DOC_ID, notifyOperators } from './operator-push';

const NAME = 'securityWatchdog';
const STALE_MS = 30 * 60_000;
const WINDOW_MS = 6 * 60 * 60_000;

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

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const minutesSince = (iso: string, now: Date): number => Math.floor((now.getTime() - Date.parse(iso)) / 60_000);
const isTime = (iso: string): boolean => !Number.isNaN(Date.parse(iso));

/** True when the finding was reported less than 6 h ago, or (push failures) this very failure was reported before. */
function isHeld(finding: Finding, reported: Reported, health: Record<string, unknown>, now: Date): boolean {
  const last = text(reported[finding]);
  if (last && now.getTime() - Date.parse(last) < WINDOW_MS) return true;
  if (finding !== 'pushFailed') return false;
  const seen = text(reported['pushFailedAt']);
  return seen !== '' && text(health['pushFailedAt']) <= seen;
}

function plansOf(health: Record<string, unknown>, now: Date): Plan[] {
  const plans: Plan[] = [];
  const sweepAt = text(health['sweepAt']);
  const hasSweep = isTime(sweepAt);
  const sweepFresh = hasSweep && now.getTime() - Date.parse(sweepAt) <= STALE_MS;
  if (hasSweep && !sweepFresh) {
    plans.push({
      finding: 'sweepDown', subject: 'securitySweep', push: true, level: 'error',
      message: 'Security watchdog: the security sweep stopped running',
      extra: { sweepAgeMinutes: minutesSince(sweepAt, now) },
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

interface Claim {
  /** what `reported` held before: restored when the report fails */
  before: Reported;
}

/** Claims the window of a finding on the health doc; undefined when it is held or no longer applies. */
async function claim(finding: Finding, nowIso: string): Promise<Claim | undefined> {
  const db = getFirestore();
  const ref = db.collection(SecurityCountersCollection).doc(HEALTH_DOC_ID);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const health = (snap.data() ?? {}) as Record<string, unknown>;
    const reported = (health['reported'] ?? {}) as Reported;
    const now = new Date(nowIso);
    if (!plansOf(health, now).some((p) => p.finding === finding) || isHeld(finding, reported, health, now)) return undefined;
    const patch: Reported = { [finding]: nowIso };
    if (finding === 'pushFailed') patch['pushFailedAt'] = text(health['pushFailedAt']);
    tx.set(ref, { reported: patch }, { merge: true });
    return { before: { [finding]: text(reported[finding]), ...(finding === 'pushFailed' ? { pushFailedAt: text(reported['pushFailedAt']) } : {}) } };
  });
}

/** Frees the window claimed at `nowIso`, but only while it is still ours. */
async function release(finding: Finding, nowIso: string, { before }: Claim): Promise<void> {
  const db = getFirestore();
  const ref = db.collection(SecurityCountersCollection).doc(HEALTH_DOC_ID);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (text((snap.get('reported') as Reported | undefined)?.[finding]) === nowIso) tx.set(ref, { reported: before }, { merge: true });
  });
}

async function raise(plan: Plan & { subject: string }, now: Date): Promise<void> {
  const type = 'detectionDown';
  const activityKey = await recordActivity({
    type, tenants: ['system'], at: now.toISOString(), functionName: NAME, details: { finding: plan.finding },
  });
  const { eventKey } = await raiseEvent({
    type, tenants: ['system'], subject: plan.subject, rules: [plan.finding], score: HEALTH_RULE_SCORE, activityKey, fields: { details: { finding: plan.finding } }, at: now,
  });
  if (!plan.push) return;
  const event = await getFirestore().collection(SecurityEventCollection).doc(eventKey).get();
  if (event.exists) await notifyOperators({ ...(event.data() as SecurityEventModel), okey: eventKey });
}

/** One run. Throws after all findings were handled when raising an event failed (its window is free again). */
export async function runSecurityWatchdog(now: Date): Promise<void> {
  const snap = await getFirestore().collection(SecurityCountersCollection).doc(HEALTH_DOC_ID).get();
  if (!snap.exists) return; // the sweep is not deployed yet
  const health = (snap.data() ?? {}) as Record<string, unknown>;
  const nowIso = now.toISOString();
  const errors: unknown[] = [];
  for (const plan of plansOf(health, now)) {
    try {
      const claimed = await claim(plan.finding, nowIso);
      if (!claimed) continue;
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
