import type { SecurityEventType } from '@okr/shared-models';
import { RuleResult, severityOf } from './security-rules';

/** Spec 1.228 §5, rules E1-E5, P1-P4, S1-S3, T1-T7. Pure; the functions turn activity records and counters into signals. */

export type ExportRuleId = 'exportBurst' | 'exportAfterSuspicious' | 'exportForeign' | 'firstExport' | 'carddavNew' | 'impersonatedSensitive';
export type RoleRuleId = 'roleGrantPriv' | 'roleSelf' | 'roleAfterSuspicious' | 'roleOffHours';
export type CredentialRuleId = 'credAfterSuspicious' | 'credForeign' | 'impersonatedSensitive';
export type AdminRuleId =
  | 'impersonation' | 'adminSetCredential' | 'adminAfterSuspicious' | 'adminBurst' | 'targetPrivileged' | 'securityConfig' | 'deleteLogin';
export type StepUpRuleId = 'stepUpFailBurst';
export type AdminAction =
  | 'impersonate' | 'setPassword' | 'createLogin' | 'updateLogin' | 'deleteLogin' | 'swapLoginEmail'
  | 'setLoginId' | 'syncAccount' | 'resetMailByAdmin' | 'listUsers' | 'securityConfig'
  | 'setUserRoles'; // only its refusals: the users trigger judges the change itself

export type ActivityRuleId = ExportRuleId | RoleRuleId | CredentialRuleId | AdminRuleId | StepUpRuleId;

/** Each id once (impersonatedSensitive belongs to export and credential rules). Order = evaluation and output order within a group. */
export const ACTIVITY_RULE_IDS: readonly ActivityRuleId[] = [
  'exportBurst', 'exportAfterSuspicious', 'exportForeign', 'firstExport', 'carddavNew', 'impersonatedSensitive',
  'roleGrantPriv', 'roleSelf', 'roleAfterSuspicious', 'roleOffHours',
  'credAfterSuspicious', 'credForeign',
  'impersonation', 'adminSetCredential', 'adminAfterSuspicious', 'adminBurst', 'targetPrivileged', 'securityConfig', 'deleteLogin',
  'stepUpFailBurst',
];

export const ACTIVITY_RULE_SCORES: Readonly<Record<ActivityRuleId, number>> = {
  exportBurst: 50, exportAfterSuspicious: 80, exportForeign: 60, firstExport: 10, carddavNew: 40, impersonatedSensitive: 80,
  roleGrantPriv: 40, roleSelf: 90, roleAfterSuspicious: 80, roleOffHours: 15,
  credAfterSuspicious: 80, credForeign: 60,
  impersonation: 60, adminSetCredential: 60, adminAfterSuspicious: 90, adminBurst: 60, targetPrivileged: 30, securityConfig: 90, deleteLogin: 30,
  stepUpFailBurst: 60,
};

export const PRIVILEGED_ROLE_NAMES: readonly string[] = ['admin', 'privileged', 'treasurer', 'auditor', 'paymentApprover'];

/** Session events that count as a possible account takeover (spec change 10). */
export const TAKEOVER_EVENT_TYPES: readonly SecurityEventType[] = [
  'signInForeign', 'impossibleTravel', 'newDevicePrivileged', 'signInWhileRowing', 'parallelSessions', 'unusualSession',
];

const EXPORT_BURST_COUNT = 5;
/** E1: pii rows of one user in one hour */
export const EXPORT_BURST_ROWS = 500;
const ADMIN_BURST = { impersonate: 3, setPassword: 3, listUsers: 20 } as const;
const PRIVILEGED_WRITER_FACTOR = 1.5;
/** S3: failed step-ups of one user within STEP_UP_FAIL_WINDOW_MS */
const STEP_UP_FAIL_COUNT = 3;
export const STEP_UP_FAIL_WINDOW_MS = 15 * 60_000;

function result<R extends ActivityRuleId>(order: readonly R[], fired: ReadonlySet<R>, factor = 1): RuleResult<R> {
  const rules = order.filter((id) => fired.has(id));
  const score = Math.round(rules.reduce((acc, id) => acc + ACTIVITY_RULE_SCORES[id], 0) * factor);
  return { rules, score, severity: severityOf(score) };
}

const EXPORT_ORDER: readonly ExportRuleId[] = ACTIVITY_RULE_IDS.slice(0, 6) as ExportRuleId[];
const ROLE_ORDER: readonly RoleRuleId[] = ACTIVITY_RULE_IDS.slice(6, 10) as RoleRuleId[];
const CRED_ORDER: readonly CredentialRuleId[] = ['credAfterSuspicious', 'credForeign', 'impersonatedSensitive'];
const ADMIN_ORDER: readonly AdminRuleId[] = ACTIVITY_RULE_IDS.slice(12, 19) as AdminRuleId[];
const STEP_UP_ORDER: readonly StepUpRuleId[] = ['stepUpFailBurst'];

export interface ExportSignals {
  kind: string; // 'export', 'print', 'carddav', ...
  pii: boolean;
  rows: number;
  piiExportsLastHour: number; // incl. this one
  piiRowsLastHour: number; // incl. this one
  piiExportIn90d: boolean; // an earlier pii export within 90 days
  takeoverWithin24h: boolean;
  countryAllowed: boolean | null; // null = unknown
  impersonated: boolean;
  carddavNewNetwork: boolean;
}

export function evaluateExportRules(s: ExportSignals): RuleResult<ExportRuleId> {
  const fired = new Set<ExportRuleId>();
  if (s.pii) {
    if (s.piiExportsLastHour >= EXPORT_BURST_COUNT || s.piiRowsLastHour >= EXPORT_BURST_ROWS) fired.add('exportBurst');
    if (s.takeoverWithin24h) fired.add('exportAfterSuspicious');
    if (s.countryAllowed === false) fired.add('exportForeign');
    if (!s.piiExportIn90d && s.kind !== 'print') fired.add('firstExport');
    if (s.impersonated) fired.add('impersonatedSensitive');
  }
  if (s.kind === 'carddav' && s.carddavNewNetwork) fired.add('carddavNew');
  return result(EXPORT_ORDER, fired);
}

export interface RoleSignals {
  isGroup: boolean; // group-admin change instead of a role change
  added: string[];
  removed: string[];
  writer: string;
  target: string;
  writerIsUser: boolean; // false = a Cloud Function or the console wrote
  writerPrivileged: boolean;
  writerTakeoverWithin24h: boolean;
  zurichHour: number; // 0-23
}

export function evaluateRoleRules(s: RoleSignals): RuleResult<RoleRuleId> {
  const fired = new Set<RoleRuleId>();
  if (!s.writerIsUser) return result(ROLE_ORDER, fired);
  const grantsPriv = s.added.some((r) => PRIVILEGED_ROLE_NAMES.includes(r));
  if (grantsPriv) fired.add('roleGrantPriv');
  if (!s.isGroup && s.writer === s.target) fired.add('roleSelf');
  if (s.writerTakeoverWithin24h) fired.add('roleAfterSuspicious');
  if (s.added.length > 0 && (s.zurichHour >= 23 || s.zurichHour < 6)) fired.add('roleOffHours');
  return result(ROLE_ORDER, fired, grantsPriv && s.writerPrivileged ? PRIVILEGED_WRITER_FACTOR : 1);
}

export interface CredentialSignals {
  kind: 'passkeyAdded' | 'passkeyRemoved' | 'password' | 'email' | 'loginId';
  takeoverWithin24h: boolean;
  countryAllowed: boolean | null;
  impersonated: boolean;
}

export function evaluateCredentialRules(s: CredentialSignals): RuleResult<CredentialRuleId> {
  const fired = new Set<CredentialRuleId>();
  if (s.takeoverWithin24h && (s.kind === 'passkeyAdded' || s.kind === 'email' || s.kind === 'password')) fired.add('credAfterSuspicious');
  if (s.countryAllowed === false) fired.add('credForeign');
  if (s.impersonated) fired.add('impersonatedSensitive');
  return result(CRED_ORDER, fired);
}

export interface AdminSignals {
  action: AdminAction;
  emailChanged: boolean;
  initialPassword: boolean;
  adminTakeoverWithin24h: boolean;
  lastHour: { impersonate: number; setPassword: number; listUsers: number }; // incl. this one
  targetPrivileged: boolean;
}

export function evaluateAdminRules(s: AdminSignals): RuleResult<AdminRuleId> {
  const fired = new Set<AdminRuleId>();
  const setsCredential =
    s.action === 'setPassword' || s.action === 'swapLoginEmail' || s.action === 'setLoginId' ||
    (s.action === 'updateLogin' && s.emailChanged) || (s.action === 'createLogin' && s.initialPassword);
  if (s.action === 'impersonate') fired.add('impersonation');
  if (setsCredential) fired.add('adminSetCredential');
  if (s.adminTakeoverWithin24h) fired.add('adminAfterSuspicious');
  if (
    s.lastHour.impersonate >= ADMIN_BURST.impersonate || s.lastHour.setPassword >= ADMIN_BURST.setPassword ||
    s.lastHour.listUsers >= ADMIN_BURST.listUsers
  ) fired.add('adminBurst');
  if (s.targetPrivileged && (s.action === 'impersonate' || setsCredential || s.action === 'deleteLogin')) fired.add('targetPrivileged');
  if (s.action === 'securityConfig') fired.add('securityConfig');
  if (s.action === 'deleteLogin') fired.add('deleteLogin');
  return result(ADMIN_ORDER, fired);
}

/** S3. `failedIn15Min`: failed step-ups of the user within STEP_UP_FAIL_WINDOW_MS, this one included. */
export function evaluateStepUpRules(failedIn15Min: number): RuleResult<StepUpRuleId> {
  return result(STEP_UP_ORDER, new Set<StepUpRuleId>(failedIn15Min >= STEP_UP_FAIL_COUNT ? ['stepUpFailBurst'] : []));
}
