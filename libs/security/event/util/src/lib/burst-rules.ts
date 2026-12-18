import type { SecurityEventType } from '@okr/shared-models';

/** Spec 1.228 §5, rules A1-A4. Pure; the sweep turns log entries and counters into samples. */

export type BurstRuleId = 'failBurst' | 'enum' | 'reset' | 'rejected';

/** Evaluation and output order = order of the union above. */
export const BURST_RULE_IDS: readonly BurstRuleId[] = ['failBurst', 'enum', 'reset', 'rejected'];

export const BURST_RULE_SCORES: Readonly<Record<BurstRuleId, number>> = { failBurst: 60, enum: 60, reset: 40, rejected: 30 };

export interface AttemptSample {
  at: string; // ISO UTC
  kind: 'loginFailed' | 'resetRequested';
  source: 'log' | 'proxied' | 'callable';
  account: string; // uid, or the attempted name when unknown; '' = none
  known: boolean;
  ip: string; // '' = do not count by IP
}

export interface BurstFinding {
  rule: BurstRuleId;
  type: SecurityEventType;
  by: 'account' | 'ip';
  subject: string;
  count: number;
  lastAt: string;
  score: number;
}

const FAIL_WINDOW_MS = 15 * 60_000;
const HOUR_MS = 60 * 60_000;
/** Attempts (enumNames: distinct names) that make a finding. Whoever limits the samples must keep at least this many per subject. */
export const BURST_THRESHOLDS = { failByAccount: 10, failByIp: 30, enumNames: 20, resetByAccount: 5 } as const;
const REJECTED_FACTOR = 5;

interface Timed {
  t: number;
  s: AttemptSample;
}

/** A counter the sweep keeps up to date while samples enter and leave the window. */
interface Tally {
  add(s: AttemptSample): void;
  remove(s: AttemptSample): void;
  value(): number;
}

/** Log entries add up; the proxy and the callable see the same failures, so the larger of the two counts. */
function accountTally(): Tally {
  const n = { log: 0, proxied: 0, callable: 0 };
  return {
    add: (s) => void n[s.source]++,
    remove: (s) => void n[s.source]--,
    value: () => n.log + Math.max(n.proxied, n.callable),
  };
}

function plainTally(): Tally {
  let n = 0;
  return { add: () => void n++, remove: () => void n--, value: () => n };
}

function distinctNameTally(): Tally {
  const names = new Map<string, number>();
  return {
    add: (s) => void names.set(s.account, (names.get(s.account) ?? 0) + 1),
    remove: (s) => {
      const left = (names.get(s.account) ?? 0) - 1;
      if (left > 0) names.set(s.account, left);
      else names.delete(s.account);
    },
    value: () => names.size,
  };
}

/**
 * Slides a window over time-sorted samples (two pointers, linear). Attempts at most `windowMs` apart belong
 * together. Returns the window with the largest tally value; a tie goes to the later window.
 */
function bestWindow(sorted: readonly Timed[], windowMs: number, tally: Tally): { count: number; lastAt: string } {
  let left = 0;
  let best = { count: 0, lastAt: '' };
  for (let right = 0; right < sorted.length; right++) {
    tally.add(sorted[right].s);
    while (sorted[right].t - sorted[left].t > windowMs) tally.remove(sorted[left++].s);
    const value = tally.value();
    if (value >= best.count) best = { count: value, lastAt: sorted[right].s.at };
  }
  return best;
}

function groupBy(samples: readonly Timed[], keyOf: (s: AttemptSample) => string): Map<string, Timed[]> {
  const groups = new Map<string, Timed[]>();
  for (const x of samples) {
    const key = keyOf(x.s);
    if (key === '') continue;
    const list = groups.get(key);
    if (list) list.push(x);
    else groups.set(key, [x]);
  }
  return groups;
}

export function evaluateBursts(samples: readonly AttemptSample[]): BurstFinding[] {
  const timed: Timed[] = samples
    .map((s) => ({ t: Date.parse(s.at), s }))
    .filter((x) => Number.isFinite(x.t)) // a malformed time can be neither ordered nor evicted
    .sort((a, b) => a.t - b.t);
  const findings: BurstFinding[] = [];

  const scan = (
    rule: BurstRuleId,
    type: SecurityEventType,
    by: 'account' | 'ip',
    input: readonly Timed[],
    keyOf: (s: AttemptSample) => string,
    windowMs: number,
    makeTally: () => Tally,
    threshold: number,
  ): void => {
    for (const [subject, group] of groupBy(input, keyOf)) {
      const { count, lastAt } = bestWindow(group, windowMs, makeTally());
      if (count >= threshold) findings.push({ rule, type, by, subject, count, lastAt, score: BURST_RULE_SCORES[rule] });
    }
  };

  const logins = timed.filter((x) => x.s.kind === 'loginFailed');
  scan('failBurst', 'loginFailedBurst', 'account', logins, (s) => s.account, FAIL_WINDOW_MS, accountTally, BURST_THRESHOLDS.failByAccount);
  scan('failBurst', 'loginFailedBurst', 'ip', logins, (s) => s.ip, FAIL_WINDOW_MS, plainTally, BURST_THRESHOLDS.failByIp);

  const unknown = logins.filter((x) => !x.s.known && x.s.account !== '');
  scan('enum', 'enumeration', 'ip', unknown, (s) => s.ip, HOUR_MS, distinctNameTally, BURST_THRESHOLDS.enumNames);

  const resets = timed.filter((x) => x.s.kind === 'resetRequested');
  scan('reset', 'resetBurst', 'account', resets, (s) => s.account, HOUR_MS, accountTally, BURST_THRESHOLDS.resetByAccount);

  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return findings.sort(
    (a, b) => BURST_RULE_IDS.indexOf(a.rule) - BURST_RULE_IDS.indexOf(b.rule) || cmp(a.by, b.by) || cmp(a.subject, b.subject),
  );
}

/** A4: the last hour is at least `floor` and more than five times the weekly hourly mean. */
export function isRejectedSpike(lastHour: number, weeklyHourlyMean: number, floor: number): boolean {
  return lastHour >= floor && lastHour > REJECTED_FACTOR * weeklyHourlyMean;
}
