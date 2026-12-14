import type { Signal } from '@angular/core';
import type { SecurityEventStatus, SecurityEventType, SecuritySeverity } from '@okr/shared-models';
import type { SessionRuleId } from './security-rules';

/**
 * Mirrors the lib path (`libs/security/event/util/src/i18n` → `assets/i18n/security/event/util`).
 * The `util` segment is part of the scope.
 */
const PFX = '@security/event/util.';

export type SecurityOperatorAction = 'acknowledge' | 'falsePositive' | 'note' | 'forceLogout' | 'disableAccount' | 'legalHold' | 'releaseHold';

export const SECURITY_EVENT_TYPES: readonly SecurityEventType[] = [
  'loginFailedBurst', 'resetBurst', 'enumeration', 'rejectedBurst', 'signInForeign', 'impossibleTravel',
  'newDevicePrivileged', 'signInWhileRowing', 'parallelSessions', 'blockedSignIn', 'export', 'print',
  'exportBurst', 'exportAfterSuspicious', 'roleChanged', 'groupAdminChanged', 'credentialChanged',
  'stepUp', 'stepUpFailed', 'adminAction', 'callDenied',
];
export const SECURITY_SEVERITIES: readonly SecuritySeverity[] = ['info', 'low', 'medium', 'high'];
export const SECURITY_STATUSES: readonly SecurityEventStatus[] = ['open', 'acknowledged', 'falsePositive', 'actioned'];
export const SECURITY_OPERATOR_ACTIONS: readonly SecurityOperatorAction[] = [
  'acknowledge', 'falsePositive', 'note', 'forceLogout', 'disableAccount', 'legalHold', 'releaseHold',
];
export const SECURITY_SESSION_RULE_IDS: readonly SessionRuleId[] = ['foreign', 'travel', 'newNet', 'newDevice', 'rowing', 'parallel', 'vpnHosting'];

const keyMap = <T extends string>(group: string, ids: readonly T[]) =>
  Object.fromEntries(ids.map((id) => [id, `${PFX}${group}.${id}`])) as Record<T, string>;

/** Data-driven keys: look up by event type / severity / status / action / rule id. */
export const SECURITY_EVENT_I18N_KEYS = {
  type: keyMap('type', SECURITY_EVENT_TYPES),
  severity: keyMap('severity', SECURITY_SEVERITIES),
  status: keyMap('status', SECURITY_STATUSES),
  action: keyMap('action', SECURITY_OPERATOR_ACTIONS),
  rule: keyMap('rule', SECURITY_SESSION_RULE_IDS),
};

/** Flat key list for `I18nService.translateAll`. */
export const SECURITY_EVENT_I18N_FLAT_KEYS: readonly string[] = [
  ...Object.values(SECURITY_EVENT_I18N_KEYS.type),
  ...Object.values(SECURITY_EVENT_I18N_KEYS.severity),
  ...Object.values(SECURITY_EVENT_I18N_KEYS.status),
  ...Object.values(SECURITY_EVENT_I18N_KEYS.action),
  ...Object.values(SECURITY_EVENT_I18N_KEYS.rule),
];

export interface SecurityEventI18n {
  type: Record<SecurityEventType, Signal<string>>;
  severity: Record<SecuritySeverity, Signal<string>>;
  status: Record<SecurityEventStatus, Signal<string>>;
  action: Record<SecurityOperatorAction, Signal<string>>;
  rule: Record<SessionRuleId, Signal<string>>;
}
