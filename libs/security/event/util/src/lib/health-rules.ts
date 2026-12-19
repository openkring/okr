/** Spec 1.228 H1: the rules of the watchdog that checks the detection itself. */

export type HealthRuleId = 'sweepDown' | 'pushFailed' | 'overload' | 'auditDown';

export const HEALTH_RULE_IDS: readonly HealthRuleId[] = ['sweepDown', 'pushFailed', 'overload', 'auditDown'];

/** All of them mean the detection is blind or deaf: the highest score. */
export const HEALTH_RULE_SCORE = 90;
