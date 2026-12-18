import { RuleResult, severityOf } from './security-rules';

/** Spec 1.228 §5, rules D1-D6. Pure; the functions turn hourly denial counters into signals. */

export type DenialCode = 'permission-denied' | 'not-found' | 'unauthenticated';

export const DENIAL_CODES: readonly DenialCode[] = ['permission-denied', 'not-found', 'unauthenticated'];

export type DenialRuleId =
  | 'deniedAdminCall' | 'deniedBurst' | 'notFoundProbe' | 'unauthBurst' | 'deniedAfterSuspicious' | 'deniedImpersonated';

export const DENIAL_RULE_IDS: readonly DenialRuleId[] = [
  'deniedAdminCall', 'deniedBurst', 'notFoundProbe', 'unauthBurst', 'deniedAfterSuspicious', 'deniedImpersonated',
];

export const DENIAL_RULE_SCORES: Readonly<Record<DenialRuleId, number>> = {
  deniedAdminCall: 70, deniedBurst: 50, notFoundProbe: 50, unauthBurst: 40, deniedAfterSuspicious: 30, deniedImpersonated: 20,
};

export const DENIAL_THRESHOLDS = { deniedBurst: 5, deniedBurstFunctions: 2, notFound: 20, unauth: 20 } as const;

export interface DenialSample {
  by: 'uid' | 'ip';
  /** code -> (function label -> count), one hour window merged */
  counts: Record<DenialCode, Record<string, number>>;
  impersonated: boolean;
}

const ORDER: readonly DenialRuleId[] = DENIAL_RULE_IDS;

function result(fired: ReadonlySet<DenialRuleId>): RuleResult<DenialRuleId> {
  const rules = ORDER.filter((id) => fired.has(id));
  const score = rules.reduce((acc, id) => acc + DENIAL_RULE_SCORES[id], 0);
  return { rules, score, severity: severityOf(score) };
}

function total(byLabel: Record<string, number> | undefined): number {
  return Object.values(byLabel ?? {}).reduce((acc, n) => acc + n, 0);
}

export function evaluateDenials(s: DenialSample, ctx: { suspicious: boolean }): RuleResult<DenialRuleId> {
  const fired = new Set<DenialRuleId>();
  if (s.by === 'uid') {
    const perm = s.counts['permission-denied'] ?? {};
    const labels = Object.values(perm).filter((n) => n > 0).length;
    if (total(perm) >= DENIAL_THRESHOLDS.deniedBurst && labels >= DENIAL_THRESHOLDS.deniedBurstFunctions) fired.add('deniedBurst');
  }
  if (total(s.counts['not-found']) >= DENIAL_THRESHOLDS.notFound) fired.add('notFoundProbe');
  if (s.by === 'ip' && total(s.counts['unauthenticated']) >= DENIAL_THRESHOLDS.unauth) fired.add('unauthBurst');
  if (fired.size > 0) {
    if (ctx.suspicious) fired.add('deniedAfterSuspicious');
    if (s.impersonated) fired.add('deniedImpersonated');
  }
  return result(fired);
}

export function evaluateAdminDenial(ctx: { suspicious: boolean; impersonated: boolean }): RuleResult<DenialRuleId> {
  const fired = new Set<DenialRuleId>(['deniedAdminCall']);
  if (ctx.suspicious) fired.add('deniedAfterSuspicious');
  if (ctx.impersonated) fired.add('deniedImpersonated');
  return result(fired);
}
