import type { Signal } from '@angular/core';
import type { SecurityEventStatus, SecurityEventType, SecuritySeverity } from '@okr/shared-models';
import { ACTIVITY_RULE_IDS, type ActivityRuleId } from './activity-rules';
import { TRIGGER_RULE_IDS, type TriggerRuleId } from './trigger-rules';
import { DENIAL_RULE_IDS, type DenialRuleId } from './denial-rules';
import { BURST_RULE_IDS, type BurstRuleId } from './burst-rules';
import { HEALTH_RULE_IDS, type HealthRuleId } from './health-rules';
import { INFRA_RULE_IDS, RANSOMWARE_RULE_IDS, type InfraRuleId, type RansomwareRuleId } from './ransomware-rules';
import { SESSION_RULE_IDS, type SessionRuleId } from './security-rules';

/**
 * Mirrors the lib path (`libs/security/event/util/src/i18n` → `assets/i18n/security/event/util`).
 * The `util` segment is part of the scope.
 */
const PFX = '@security/event/util.';

export type SecurityOperatorAction = 'acknowledge' | 'falsePositive' | 'note' | 'forceLogout' | 'disableAccount' | 'allowOnce' | 'legalHold' | 'releaseHold';

export const SECURITY_EVENT_TYPES: readonly SecurityEventType[] = [
  'loginFailedBurst', 'resetBurst', 'enumeration', 'rejectedBurst', 'signInForeign', 'impossibleTravel',
  'newDevicePrivileged', 'signInWhileRowing', 'parallelSessions', 'unusualSession', 'blockedSignIn', 'export', 'print',
  'exportBurst', 'exportAfterSuspicious', 'roleChanged', 'groupAdminChanged', 'credentialChanged',
  'stepUp', 'stepUpFailed', 'adminAction', 'callDenied', 'paymentFraud', 'massMailing', 'massDelete', 'persistence', 'vaultProbe', 'ransomware', 'infraChange', 'detectionDown',
];
export const SECURITY_SEVERITIES: readonly SecuritySeverity[] = ['info', 'low', 'medium', 'high'];
export const SECURITY_STATUSES: readonly SecurityEventStatus[] = ['open', 'acknowledged', 'falsePositive', 'actioned'];
export const SECURITY_OPERATOR_ACTIONS: readonly SecurityOperatorAction[] = [
  'acknowledge', 'falsePositive', 'note', 'forceLogout', 'disableAccount', 'allowOnce', 'legalHold', 'releaseHold',
];

/** Every rule label the operator page can show: the session, burst, watchdog, activity, trigger, denial, ransomware and infra rules. */
export const SECURITY_RULE_LABEL_IDS: readonly (SessionRuleId | BurstRuleId | HealthRuleId | ActivityRuleId | TriggerRuleId | DenialRuleId | RansomwareRuleId | InfraRuleId)[] = [
  ...SESSION_RULE_IDS, ...BURST_RULE_IDS, ...HEALTH_RULE_IDS, ...ACTIVITY_RULE_IDS, ...TRIGGER_RULE_IDS, ...DENIAL_RULE_IDS,
  ...RANSOMWARE_RULE_IDS, ...INFRA_RULE_IDS,
];

const keyMap = <T extends string>(group: string, ids: readonly T[]) =>
  Object.fromEntries(ids.map((id) => [id, `${PFX}${group}.${id}`])) as Record<T, string>;

/** Data-driven keys: look up by event type / severity / status / action / rule id. */
export const SECURITY_EVENT_I18N_KEYS = {
  type: keyMap('type', SECURITY_EVENT_TYPES),
  severity: keyMap('severity', SECURITY_SEVERITIES),
  status: keyMap('status', SECURITY_STATUSES),
  action: keyMap('action', SECURITY_OPERATOR_ACTIONS),
  rule: keyMap('rule', SECURITY_RULE_LABEL_IDS),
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
  rule: Record<SessionRuleId | BurstRuleId | HealthRuleId | ActivityRuleId | TriggerRuleId | DenialRuleId | RansomwareRuleId | InfraRuleId, Signal<string>>;
}

/** Static keys of the operator page `/operator/security` (spec 1.228 §6.2). */
export const SECURITY_EVENT_PAGE_I18N_KEYS = {
  title: PFX + 'page.title',
  empty: PFX + 'page.empty',
  not_operator: PFX + 'page.notOperator',
  open_counts: PFX + 'page.openCounts',
  filter_all: PFX + 'page.filter.all',
  filter_severity: PFX + 'page.filter.severity',
  filter_type: PFX + 'page.filter.type',
  filter_status: PFX + 'page.filter.status',
  filter_from: PFX + 'page.filter.from',
  filter_to: PFX + 'page.filter.to',
  col_time: PFX + 'page.col.time',
  col_severity: PFX + 'page.col.severity',
  col_type: PFX + 'page.col.type',
  col_subject: PFX + 'page.col.subject',
  col_country: PFX + 'page.col.country',
  col_count: PFX + 'page.col.count',
  detail_title: PFX + 'page.detail.title',
  detail_actions: PFX + 'page.detail.actions',
  field_created: PFX + 'page.field.created',
  field_status: PFX + 'page.field.status',
  field_severity: PFX + 'page.field.severity',
  field_score: PFX + 'page.field.score',
  field_type: PFX + 'page.field.type',
  field_person: PFX + 'page.field.person',
  field_login: PFX + 'page.field.login',
  field_ip: PFX + 'page.field.ip',
  field_country: PFX + 'page.field.country',
  field_network: PFX + 'page.field.network',
  field_user_agent: PFX + 'page.field.userAgent',
  field_count: PFX + 'page.field.count',
  field_handled: PFX + 'page.field.handled',
  field_note: PFX + 'page.field.note',
  field_legal_hold: PFX + 'page.field.legalHold',
  field_details: PFX + 'page.field.details',
  rules_title: PFX + 'page.rules.title',
  rules_empty: PFX + 'page.rules.empty',
  history_title: PFX + 'page.history.title',
  history_empty: PFX + 'page.history.empty',
  history_verified: PFX + 'page.history.verified',
  history_broken: PFX + 'page.history.broken',
  history_unverified: PFX + 'page.history.unverified',
  activity_title: PFX + 'page.activity.title',
  activity_empty: PFX + 'page.activity.empty',
  activity_more: PFX + 'page.activity.more',
  activity_deploys: PFX + 'page.activity.deploys',
  activity_deploys_show: PFX + 'page.activity.deploysShow',
  activity_deploys_hide: PFX + 'page.activity.deploysHide',
  yes: PFX + 'page.yes',
  no: PFX + 'page.no',
  cancel: PFX + 'page.cancel',
  ok: PFX + 'page.ok',
  confirm_force_logout: PFX + 'page.confirm.forceLogout',
  confirm_disable_account: PFX + 'page.confirm.disableAccount',
  confirm_allow_once: PFX + 'page.confirm.allowOnce',
  result_done: PFX + 'page.result.done',
  result_failed: PFX + 'page.result.failed',
  result_partial: PFX + 'page.result.partial',
  result_denied: PFX + 'page.result.denied',
  result_own_account: PFX + 'page.result.ownAccount',
  result_no_user: PFX + 'page.result.noUser',
  result_not_found: PFX + 'page.result.notFound',
  note_title: PFX + 'page.note.title',
  note_label: PFX + 'page.note.label',
  note_placeholder: PFX + 'page.note.placeholder',
  note_save: PFX + 'page.note.save',
  lock_locked_by: PFX + 'page.lock.lockedBy',
  lock_locked_auto: PFX + 'page.lock.lockedAuto',
  lock_locked_auto_plain: PFX + 'page.lock.lockedAutoPlain',
  lock_locked_plain: PFX + 'page.lock.lockedPlain',
  lock_since_unknown: PFX + 'page.lock.sinceUnknown',
  lock_by_operator: PFX + 'page.lock.byOperator',
  lock_reason: PFX + 'page.lock.reason',
  lock_open: PFX + 'page.lock.open',
  lock_unknown: PFX + 'page.lock.unknown',
  lock_loading: PFX + 'page.lock.loading',
  lock_lock: PFX + 'page.lock.lock',
  lock_unlock: PFX + 'page.lock.unlock',
  lock_lock_confirm: PFX + 'page.lock.lockConfirm',
  lock_unlock_confirm: PFX + 'page.lock.unlockConfirm',
  lock_reason_label: PFX + 'page.lock.reasonLabel',
  lock_reason_placeholder: PFX + 'page.lock.reasonPlaceholder',
  lock_result_locked: PFX + 'page.lock.result.locked',
  lock_result_unlocked: PFX + 'page.lock.result.unlocked',
  lock_result_already_locked: PFX + 'page.lock.result.alreadyLocked',
  lock_result_already_open: PFX + 'page.lock.result.alreadyOpen',
  actor_operator: PFX + 'page.actor.operator',
  actor_automatic: PFX + 'page.actor.automatic',
  report_download: PFX + 'page.report.download',
  report_running: PFX + 'page.report.running',
  report_running_other: PFX + 'page.report.runningOther',
  report_file: PFX + 'page.report.file',
  report_ready: PFX + 'page.report.ready',
  report_checksum: PFX + 'page.report.checksum',
  report_copy: PFX + 'page.report.copy',
  report_failed: PFX + 'page.report.failed',
  report_timeout: PFX + 'page.report.timeout',
  report_open_failed: PFX + 'page.report.openFailed',
  validation_note_required: PFX + 'page.validation.noteRequired',
  validation_reason_required: PFX + 'page.validation.reasonRequired',
} satisfies Record<string, string>;

export type SecurityEventPageI18n = { [K in keyof typeof SECURITY_EVENT_PAGE_I18N_KEYS]: Signal<string> };
