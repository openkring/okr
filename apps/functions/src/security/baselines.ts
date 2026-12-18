// Sweep step `baselines` (spec 1.228 §8a, Plan E): two parts that share the time of the step and are isolated from each other.
//
// 1. W1 project part and W6: the last full hours of Firestore deletes, Firestore reads and Storage egress of the whole project
//    are compared with the mean of the 168 hours before each of them (Cloud Monitoring, hours without a point count as 0, so
//    a metric with little history is judged by its floor). A spike is above the floor AND more than 10x that mean.
//    - Only hours that ended at least 10 minutes ago (metrics arrive late), each hour once per metric (claim). After missed
//      sweeps the step catches up on at most the last 3 hours.
//    - Rule `massWipe` with subject `massWipe:project` for deletes, rule `exfiltration` with `exfiltration:reads` and
//      `exfiltration:egress`. None of them ever locks the project: an hourly sum names no writer and includes our own jobs
//      (migrations, cleanup), so `autoLock` is off. The per-writer W1 in wipe-check.ts is the one that can lock.
//    - An open `deploy` or `maintenance` window during that hour records the activity only; an unknown window raises.
// 2. Alarms that could not be sent (`details.raiseFailed === 'true'`, set by raise-surely.ts, which stores the raise itself in
//    `details.raiseInput<n>`): they are raised again exactly as stored, oldest first, at most 50 per sweep, and their marks are
//    cleared on success. The part runs BEFORE the metrics (an alarm marked in this sweep waits for the next one) and leaves
//    them 10 s of the step. Every mark read ends raised, kept for a retry (younger than 24 h) or closed (older, or without
//    readable data: `details.raiseExpired: 'true'`). The query is one equality on the automatic index of `details.raiseFailed`
//    (no composite index); when a read comes back full, the closed ones drop out of it and it is read again (5 reads at most).
// Logs carry error codes only, never a writer, uid, email or file name.
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import {
  BASELINE_FLOORS, BASELINE_HOURS, RANSOMWARE_RULE_SCORES, isBaselineSpike,
} from '@okr/security-event-util';
import type { RansomwareRuleId } from '@okr/security-event-util';
import { SecurityActivityCollection } from '@okr/shared-models';
import type { SecurityActivityModel } from '@okr/shared-models';
import type { RaiseEventInput } from './events';
import { safeErrorCode } from '../_shared/error-code';
import { recordActivity } from './activity';
import { claimedCounts } from './counters';
import { windowStateAt } from './deploy-window';
import type { WindowState } from './deploy-window';
import { clearedMarks, raiseInputOf, raiseSurely } from './raise-surely';
import { readHourlySeries } from './rejected-rate';
import { SWEEP_NAME, forEachInTime, throwCollected, withClaim } from './sweep-step';
import type { SweepContext } from './sweep-step';

const HOUR_MS = 3_600_000;
/** metrics arrive some minutes late: an hour is evaluated this long after its end */
const DELAY_MS = 10 * 60_000;
/** hours evaluated per run: the last full hour and the two before it (sweeps that did not run) */
const CATCH_UP_HOURS = 3;
/** the window doc is asked at this distance through the hour */
const WINDOW_STEP_MS = 10 * 60_000;
/** one raise gets this long at most, so one that keeps failing cannot use up the time of the others */
const RAISE_BUDGET_MS = 4_000;
/** how far back a failed raise is picked up, and how many per sweep */
const PICKUP_MS = 24 * HOUR_MS;
const PICKUP_MAX = 50;
/** the youngest age at which the automatic lock may still be passed on */
const LOCK_MAX_AGE_MS = HOUR_MS;
/** marked activities read for the pickup: the query cannot order by age (that would need a composite index) */
const PICKUP_READ = 200;
/** marks closed at the same time */
const CLOSE_AT_ONCE = 25;
/** the metrics keep this much of the step: the pickup stops that long before its deadline */
const METRICS_RESERVE_MS = 10_000;
/** reads of marked activities per sweep */
const PICKUP_READS = 5;
/** the same UTC hour of this many previous days (and its two neighbours) give the usual peak */
const PEAK_DAYS = 7;
const DAY_MS = 24 * HOUR_MS;

interface Metric {
  /** `details.metric` and part of the claim and activity ids */
  name: 'deletes' | 'reads' | 'egress';
  filter: string;
  floor: number;
  rule: RansomwareRuleId;
  subject: string;
}

const METRICS: readonly Metric[] = [
  { name: 'deletes', filter: 'metric.type="firestore.googleapis.com/document/delete_count"', floor: BASELINE_FLOORS.deletes, rule: 'massWipe', subject: 'massWipe:project' },
  { name: 'reads', filter: 'metric.type="firestore.googleapis.com/document/read_count"', floor: BASELINE_FLOORS.reads, rule: 'exfiltration', subject: 'exfiltration:reads' },
  { name: 'egress', filter: 'metric.type="storage.googleapis.com/network/sent_bytes_count"', floor: BASELINE_FLOORS.egressBytes, rule: 'exfiltration', subject: 'exfiltration:egress' },
];

const claimKeyOf = (m: Metric, hourEnd: number): string => `baseline:${m.name}|${new Date(hourEnd).toISOString()}`;
const activityIdOf = (m: Metric, hourEnd: number): string => `baseline_${m.name}_${new Date(hourEnd - 1).toISOString().slice(0, 13).replace(/[-T]/g, '')}`;
const itemDeadline = (deadline: number): number => Math.min(deadline, Date.now() + RAISE_BUDGET_MS);

/** The ends of the hours to evaluate, oldest first. */
function hourEndsOf(now: Date): number[] {
  const last = Math.floor((now.getTime() - DELAY_MS) / HOUR_MS) * HOUR_MS;
  return Array.from({ length: CATCH_UP_HOURS }, (_, i) => last - (CATCH_UP_HOURS - 1 - i) * HOUR_MS);
}

/**
 * The window state over the hour ending at `hourEnd`: a `deploy` or `maintenance` window that covers any sampled time of it,
 * else `unknown` when one read could not tell, else `none`.
 */
async function windowOfHour(hourEnd: number): Promise<WindowState> {
  const times = Array.from({ length: HOUR_MS / WINDOW_STEP_MS }, (_, i) => hourEnd - HOUR_MS + i * WINDOW_STEP_MS);
  const states = await Promise.all([...times, hourEnd - 1].map((t) => windowStateAt(t)));
  return states.find((s) => s === 'deploy' || s === 'maintenance') ?? (states.includes('unknown') ? 'unknown' : 'none');
}

async function raiseSpike(m: Metric, value: number, mean: number, hourEnd: number, deadline: number): Promise<void> {
  const window = await windowOfHour(hourEnd);
  const at = new Date(hourEnd - 1);
  const details: Record<string, string> = {
    signal: m.rule, metric: m.name, subject: m.subject, value: String(value), usual: String(Math.round(mean)),
    ...(window === 'none' ? {} : { window }),
  };
  const id = activityIdOf(m, hourEnd);
  const recorded = await recordActivity({ type: 'ransomware', tenants: [], at: at.toISOString(), functionName: SWEEP_NAME, details }, id);
  if (window === 'deploy' || window === 'maintenance') return; // our own work: recorded, not raised
  await raiseSurely({
    type: 'ransomware', tenants: [], subject: m.subject, rules: [m.rule], score: RANSOMWARE_RULE_SCORES[m.rule], activityKey: id,
    at, count: value, fields: { details },
    // an earlier try recorded the activity and may have marked it: a raise that goes through clears the mark
  }, { caller: SWEEP_NAME, autoLock: false, deadline: itemDeadline(deadline), pending: !recorded });
}

/** Part 1: the metrics. */
async function checkMetrics({ now, deadline }: SweepContext): Promise<unknown[]> {
  const hourEnds = hourEndsOf(now);
  const claimed = await claimedCounts(METRICS.flatMap((m) => hourEnds.map((e) => claimKeyOf(m, e))));
  const open = METRICS.filter((m) => hourEnds.some((e) => !claimed.has(claimKeyOf(m, e))));
  const lastEnd = hourEnds[hourEnds.length - 1];
  return forEachInTime(open, deadline, 'reading the project metrics', async (m) => {
    // one more hour than the mean needs: the neighbour of the same hour 7 days back of the oldest evaluated hour
    const sums = await readHourlySeries(m.filter, lastEnd, BASELINE_HOURS + CATCH_UP_HOURS + 1);
    for (const hourEnd of hourEnds) {
      const key = claimKeyOf(m, hourEnd);
      if (claimed.has(key)) continue;
      const value = sums.get(hourEnd) ?? 0;
      let before = 0;
      for (let k = 1; k <= BASELINE_HOURS; k++) before += sums.get(hourEnd - k * HOUR_MS) ?? 0;
      const mean = before / BASELINE_HOURS;
      let peak = 0;
      for (let day = 1; day <= PEAK_DAYS; day++) for (const near of [-1, 0, 1]) peak = Math.max(peak, sums.get(hourEnd - day * DAY_MS + near * HOUR_MS) ?? 0);
      await withClaim(key, 1, async () => {
        if (isBaselineSpike(value, mean, m.floor, peak)) await raiseSpike(m, value, mean, hourEnd, deadline);
      });
    }
  });
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

interface Marked {
  id: string;
  at: number;
  activity: Partial<SecurityActivityModel>;
  input: RaiseEventInput;
}

/** Closes marks that will not be raised again: the raise is not tried any more, `details.raiseExpired` says so. Counts the closed ones. */
async function closeMarks(ids: string[]): Promise<number> {
  const col = getFirestore().collection(SecurityActivityCollection);
  let closed = 0;
  for (let i = 0; i < ids.length; i += CLOSE_AT_ONCE) {
    const results = await Promise.allSettled(ids.slice(i, i + CLOSE_AT_ONCE).map((id) => col.doc(id).update({ ...clearedMarks(), 'details.raiseExpired': 'true' })));
    closed += results.filter((r) => r.status === 'fulfilled').length;
  }
  return closed;
}

/** The marked activities of the last 24 hours with a readable raise, oldest first, at most PICKUP_MAX; closes the others. */
async function readMarked(now: Date, deadline: number): Promise<Marked[]> {
  const since = now.getTime() - PICKUP_MS;
  const found = new Map<string, Marked>();
  let closed = 0;
  for (let read = 0; read < PICKUP_READS && Date.now() < deadline; read++) {
    const snap = await getFirestore().collection(SecurityActivityCollection).where('details.raiseFailed', '==', 'true').limit(PICKUP_READ).get();
    const stale: string[] = [];
    for (const d of snap.docs) {
      if (found.has(d.id)) continue;
      const activity = d.data() as Partial<SecurityActivityModel>;
      const at = Date.parse(str(activity.at));
      const input = raiseInputOf(activity);
      if (!input || Number.isNaN(at) || at < since) stale.push(d.id);
      else found.set(d.id, { id: d.id, at, activity, input });
    }
    const closedNow = await closeMarks(stale);
    closed += closedNow;
    if (snap.size < PICKUP_READ || closedNow === 0) break; // what is left was seen, or no room was made
  }
  if (closed) logger.error(`${SWEEP_NAME}: ${closed} failed raises closed, stale or unreadable`);
  return [...found.values()].sort((x, y) => x.at - y.at || (x.id < y.id ? -1 : 1)).slice(0, PICKUP_MAX);
}

/** Part 2: raises the marked activities again. Returns the errors; a raise that failed again counts as one. */
async function raiseMarked({ now, deadline: stepDeadline }: SweepContext): Promise<unknown[]> {
  const deadline = stepDeadline - METRICS_RESERVE_MS;
  const marked = await readMarked(now, deadline);
  const decided = (m: Marked): boolean => m.activity.details?.['autoLock'] === 'true';
  const mayLock = (m: Marked): boolean => decided(m) && now.getTime() - m.at < LOCK_MAX_AGE_MS;
  const lockWindow = marked.some(mayLock) ? await windowStateAt(now) : 'unknown';
  let failed = 0;
  const errors = await forEachInTime(marked, deadline, 'raising a marked activity', async (m) => {
    // the lock goes through the same claims as the original raise (event key and activity key): at most one lock
    const autoLock = mayLock(m) && lockWindow === 'none';
    if (!await raiseSurely({ ...m.input, activityKey: m.id }, { caller: SWEEP_NAME, autoLock, storeAutoLock: decided(m), deadline: itemDeadline(deadline), pending: true })) failed++;
  });
  if (failed) errors.push(Object.assign(new Error(`${failed} marked raises failed again`), { code: 'raiseFailed' }));
  return errors;
}

/** Sweep step: the project-wide spikes of the last full hours, and the alarms that could not be sent earlier. */
export async function checkBaselines(ctx: SweepContext): Promise<void> {
  const errors: unknown[] = [];
  for (const part of [raiseMarked, checkMetrics]) {
    try {
      errors.push(...await part(ctx));
    } catch (error) {
      logger.error(`${SWEEP_NAME}: baselines part failed (${safeErrorCode(error)})`);
      errors.push(error);
    }
  }
  throwCollected(errors);
}
