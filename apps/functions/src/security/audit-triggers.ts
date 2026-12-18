// Role, group-admin and security-settings changes (spec 1.228 §4.6, rules P1–P4; §4.7, T7).
//
// Four `…WithAuthContext` Firestore triggers make every such change visible; the Firestore rules stay the
// control, the triggers never block and never throw (a retry would log twice):
// - `securityUserWritten` (users/{uid}): a change of the true `roles` records a `roleChange` activity of the
//   target and raises `roleChanged` (details: target, before, after, added, removed, by).
// - `securityGroupWritten` (groups/{groupId}): the same on `admins[].key`, as `groupAdminChange` /
//   `groupAdminChanged` with the group key as subject.
// - `securityResponsibilityWritten` (responsibilities/{id}): a new `responsibleAvatar.key` on the
//   `payment_approver` responsibility is a role change of `paymentApprover` (subject: the responsibility).
// - `securityAppConfigWritten` (app-config/{id}): a change of `security` is a `securityConfig` admin action
//   (T7) with the old and new settings (allowed countries, alert severity: no secrets).
//
// Every trigger returns before any Firestore read when its field did not change (users/{uid} is written on
// every sign-in). The docs do not say which authType a signed-in client write carries ('app_user' or
// 'unknown'), so the writer is a user unless its type is on NON_USER_AUTH_TYPES or its id looks like an email
// (a service account), and only when users/{authId} exists. Only a user is judged by P1–P4; any other writer
// is logged as `<authType>:<authId>` (an email-shaped id hashed) and raises `info` with score 0. Every
// activity and event carries `details.authType`, so the runtime value can be confirmed. A repeated delivery
// of the same CloudEvent records nothing twice (activity id from `event.id`).
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import type { Change } from 'firebase-functions/v2';
import { onDocumentWrittenWithAuthContext } from 'firebase-functions/v2/firestore';
import type { DocumentSnapshot, FirestoreAuthEvent } from 'firebase-functions/v2/firestore';
import { evaluateRoleRules } from '@okr/security-event-util';
import { AppConfigCollection, GroupCollection, ResponsibilityCollection, UserCollection } from '@okr/shared-models';
import type { SecurityEventType } from '@okr/shared-models';
import { safeErrorCode } from '../_shared/error-code';
import { groupAdminKeys } from '../group/group-admin-keys';
import { checkActivity, loadActorContext } from './activity-check';
import type { CheckedActivity, CheckOptions, Decide } from './activity-check';
import { hash16 } from './counters';
import { recordAdminAction } from './admin-action';
import { EMPTY_GEO } from './geo';

const REGION = 'europe-west6';
const MAX_ID = 128;
const PAYMENT_APPROVER = 'payment_approver';
const PAYMENT_APPROVER_ROLE = 'paymentApprover';

type Data = Record<string, unknown>;
export type AuditWrittenEvent = FirestoreAuthEvent<Change<DocumentSnapshot> | undefined, Record<string, string>>;

/** The true role names of a `roles` map, sorted. */
const trueRoles = (roles: Record<string, unknown> | undefined): string[] =>
  Object.keys(roles ?? {}).filter((k) => !!roles?.[k]).sort();

function setDiff(before: readonly string[], after: readonly string[]): { added: string[]; removed: string[] } {
  return { added: after.filter((k) => !before.includes(k)), removed: before.filter((k) => !after.includes(k)) };
}

/** Roles granted and taken away between two `roles` maps (only true values count), each sorted. Pure. */
export function rolesDiff(
  before: Record<string, unknown> | undefined, after: Record<string, unknown> | undefined,
): { added: string[]; removed: string[] } {
  return setDiff(trueRoles(before), trueRoles(after));
}

/** Admin personKeys added and removed between two `admins[]` lists (empty keys and duplicates dropped). Pure. */
export function adminKeysDiff(
  before: { key?: string }[] | undefined, after: { key?: string }[] | undefined,
): { added: string[]; removed: string[] } {
  return setDiff(groupAdminKeys(before), groupAdminKeys(after));
}

/** Writer types that are never an end user (exit-settlement.trigger.ts writerCheck, fail closed). */
export const NON_USER_AUTH_TYPES: readonly string[] = ['service_account', 'system', 'api_key', 'unauthenticated', 'user'];

/** `<authType>:<authId>`, an email-shaped id (a service account) hashed; just the type without an id. Pure. */
export function nonUserWriter(authType: string, authId: string | undefined): string {
  const type = authType || 'unknown';
  const id = authId ?? '';
  if (!id) return type;
  return `${type}:${id.includes('@') ? hash16(id) : id.slice(0, MAX_ID)}`;
}

/**
 * Who wrote: a candidate end user by uid (any authType not on NON_USER_AUTH_TYPES, e.g. 'app_user' or
 * 'unknown', with an id that is not an email), anything else as `nonUserWriter`. A candidate counts as a user
 * only when users/{uid} exists (checked by the trigger). Pure.
 */
export function writerOf(authType: string, authId: string | undefined): { writer: string; isUser: boolean } {
  const id = authId ?? '';
  if (id && !id.includes('@') && !NON_USER_AUTH_TYPES.includes(authType)) return { writer: id.slice(0, MAX_ID), isUser: true };
  return { writer: nonUserWriter(authType, authId), isUser: false };
}

/** writerOf, with a candidate user confirmed by an existing users/{uid} (else the non-user form). */
async function resolveWriter(authType: string, authId: string | undefined): Promise<{ writer: string; isUser: boolean }> {
  const w = writerOf(authType, authId);
  if (!w.isUser) return w;
  const exists = (await getFirestore().collection(UserCollection).doc(w.writer).get()).exists;
  return exists ? w : { writer: nonUserWriter(authType, authId), isUser: false };
}

/** checkActivity options: one activity per CloudEvent, so a repeated delivery records and raises nothing. */
const onceOptions = (event: AuditWrittenEvent): CheckOptions => {
  const id = typeof event.id === 'string' && event.id ? `audit_${hash16(event.id)}` : undefined;
  return { geo: EMPTY_GEO, ...(id ? { id, onIdTaken: async () => undefined } : {}) };
};

const authTypeOf = (event: AuditWrittenEvent): string => String(event.authType ?? '') || 'unknown';

const ZURICH_HOUR = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', hour: '2-digit', hourCycle: 'h23' });

/** The hour (0–23) of `now` in Europe/Zurich. Pure. */
export function zurichHourOf(now: Date): number {
  const hour = ZURICH_HOUR.formatToParts(now).find((p) => p.type === 'hour')?.value;
  return Number(hour ?? 0) % 24;
}

/** JSON with sorted object keys at every depth, so equal settings compare equal. Pure. */
export function stableJson(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.keys(v as Data).sort().map((k) => [k, sort((v as Data)[k])]));
    }
    return v;
  };
  return JSON.stringify(sort(value ?? null));
}

const dataOf = (snap: DocumentSnapshot | undefined): Data | undefined => (snap?.exists ? snap.data() : undefined);

const tenantOf = (before: Data | undefined, after: Data | undefined): string => {
  const pick = (d: Data | undefined): string => {
    const t = d?.['tenants'];
    return Array.isArray(t) && typeof t[0] === 'string' ? t[0] : '';
  };
  return pick(after) || pick(before);
};

interface RoleChange {
  activityType: 'roleChange' | 'groupAdminChange';
  eventType: SecurityEventType;
  isGroup: boolean;
  /** the event's subject: the target uid, the group key or the responsibility key */
  subject: string;
  /** details.target: uid, group key or personKey */
  target: string;
  tenantId: string;
  added: string[];
  removed: string[];
  before: string;
  after: string;
  /** P2 roleSelf: is this writer the target? (asked only for a user writer) */
  isSelf: (writerUid: string, writerPersonKey: string) => boolean;
  /** false: record the activity but raise nothing (a provisioning write) */
  raise?: (isUser: boolean) => boolean;
  functionName: string;
}

/** Records a role / group-admin change and raises its event (always; `info` unless P1–P4 fire). Never throws. */
async function recordRoleChange(c: RoleChange, event: AuditWrittenEvent): Promise<void> {
  const authType = authTypeOf(event);
  const w = await resolveWriter(authType, event.authId);
  const raise = c.raise ? c.raise(w.isUser) : true;
  const now = new Date();
  const activity: CheckedActivity = {
    type: c.activityType,
    tenants: c.tenantId ? [c.tenantId] : [],
    uid: c.subject.slice(0, MAX_ID),
    at: now.toISOString(),
    ip: '',
    userAgent: '',
    functionName: c.functionName,
    details: {
      target: c.target.slice(0, MAX_ID),
      before: c.before,
      after: c.after,
      added: c.added.join(','),
      removed: c.removed.join(','),
      by: w.writer,
      authType: authType.slice(0, 32),
    },
  };
  const decide: Decide = async () => {
    if (!w.isUser) return { type: c.eventType, rules: [], score: 0, raise };
    const writer = await loadActorContext(w.writer, c.tenantId, '', now, EMPTY_GEO);
    const self = c.isSelf(w.writer, writer.personKey);
    const r = evaluateRoleRules({
      isGroup: c.isGroup,
      added: c.added,
      removed: c.removed,
      writer: w.writer,
      target: self ? w.writer : '',
      writerIsUser: true,
      writerPrivileged: writer.privileged,
      writerTakeoverWithin24h: writer.takeoverWithin24h,
      zurichHour: zurichHourOf(now),
    });
    return { type: c.eventType, rules: r.rules, score: r.score, raise };
  };
  await checkActivity(activity, '', decide, onceOptions(event));
}

/** Runs a trigger body; a failure is logged with its code only and never rethrown (a retry would log twice). */
async function safely(name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (error) {
    logger.warn(`${name}: failed (${safeErrorCode(error)})`);
  }
}

/** users/{uid}: a change of the true roles. */
export async function handleUserWritten(event: AuditWrittenEvent): Promise<void> {
  await safely('securityUserWritten', async () => {
    const before = dataOf(event.data?.before);
    const after = dataOf(event.data?.after);
    const roles = (d: Data | undefined): Data | undefined => d?.['roles'] as Data | undefined;
    const { added, removed } = rolesDiff(roles(before), roles(after));
    if (added.length === 0 && removed.length === 0) return;
    const uid = event.params['uid'] ?? '';
    await recordRoleChange({
      activityType: 'roleChange', eventType: 'roleChanged', isGroup: false, subject: uid, target: uid,
      tenantId: tenantOf(before, after), added, removed,
      before: trueRoles(roles(before)).join(','), after: trueRoles(roles(after)).join(','),
      isSelf: (writerUid) => writerUid === uid,
      // a function creating an account with only 'registered' is provisioning: recorded, not raised
      raise: (isUser) => isUser || !!before || removed.length > 0 || added.some((r) => r !== 'registered'),
      functionName: 'securityUserWritten',
    }, event);
  });
}

/** groups/{groupId}: a change of the admins' personKeys. */
export async function handleGroupWritten(event: AuditWrittenEvent): Promise<void> {
  await safely('securityGroupWritten', async () => {
    const before = dataOf(event.data?.before);
    const after = dataOf(event.data?.after);
    const admins = (d: Data | undefined): { key?: string }[] | undefined =>
      Array.isArray(d?.['admins']) ? (d['admins'] as { key?: string }[]) : undefined;
    const { added, removed } = adminKeysDiff(admins(before), admins(after));
    if (added.length === 0 && removed.length === 0) return;
    const groupKey = event.params['groupId'] ?? '';
    await recordRoleChange({
      activityType: 'groupAdminChange', eventType: 'groupAdminChanged', isGroup: true, subject: groupKey, target: groupKey,
      tenantId: tenantOf(before, after), added, removed,
      before: groupAdminKeys(admins(before)).join(','), after: groupAdminKeys(admins(after)).join(','),
      isSelf: () => false,
      functionName: 'securityGroupWritten',
    }, event);
  });
}

/** responsibilities/{id}: a new responsible of `payment_approver` is a role change of `paymentApprover`. */
export async function handleResponsibilityWritten(event: AuditWrittenEvent): Promise<void> {
  await safely('securityResponsibilityWritten', async () => {
    const before = dataOf(event.data?.before);
    const after = dataOf(event.data?.after);
    const approverKey = (d: Data | undefined): string => {
      if (d?.['name'] !== PAYMENT_APPROVER) return '';
      const key = (d['responsibleAvatar'] as { key?: unknown } | undefined)?.key;
      return typeof key === 'string' ? key : '';
    };
    const oldKey = approverKey(before);
    const newKey = approverKey(after);
    if (oldKey === newKey) return;
    await recordRoleChange({
      activityType: 'roleChange', eventType: 'roleChanged', isGroup: false,
      subject: event.params['id'] ?? '', target: newKey || oldKey,
      tenantId: tenantOf(before, after),
      added: newKey ? [PAYMENT_APPROVER_ROLE] : [], removed: oldKey ? [PAYMENT_APPROVER_ROLE] : [],
      before: oldKey, after: newKey,
      isSelf: (_uid, writerPersonKey) => !!newKey && writerPersonKey === newKey,
      functionName: 'securityResponsibilityWritten',
    }, event);
  });
}

/** The logged settings of `app-config.security` (allowed countries, alert severity: no secrets), stable JSON. */
export function securitySettingsOf(config: Data | undefined): string {
  const security = config?.['security'] as Data | undefined;
  return stableJson({ allowedCountries: security?.['allowedCountries'] ?? null, alertSeverity: security?.['alertSeverity'] ?? null });
}

/** app-config/{id}: a change of `security` (stable JSON) is the admin action `securityConfig` (T7). */
export async function handleAppConfigWritten(event: AuditWrittenEvent): Promise<void> {
  await safely('securityAppConfigWritten', async () => {
    const before = securitySettingsOf(dataOf(event.data?.before));
    const after = securitySettingsOf(dataOf(event.data?.after));
    if (before === after) return;
    const authType = authTypeOf(event);
    const w = await resolveWriter(authType, event.authId);
    await recordAdminAction({
      action: 'securityConfig', byUid: w.writer, tenantId: event.params['id'] ?? '', targetUid: '',
      before, after, authType: authType.slice(0, 32), ip: '', userAgent: '', functionName: 'securityAppConfigWritten',
    });
  });
}

export const securityUserWritten = onDocumentWrittenWithAuthContext(
  { document: `${UserCollection}/{uid}`, region: REGION },
  (event) => handleUserWritten(event as AuditWrittenEvent),
);

export const securityGroupWritten = onDocumentWrittenWithAuthContext(
  { document: `${GroupCollection}/{groupId}`, region: REGION },
  (event) => handleGroupWritten(event as AuditWrittenEvent),
);

export const securityResponsibilityWritten = onDocumentWrittenWithAuthContext(
  { document: `${ResponsibilityCollection}/{id}`, region: REGION },
  (event) => handleResponsibilityWritten(event as AuditWrittenEvent),
);

export const securityAppConfigWritten = onDocumentWrittenWithAuthContext(
  { document: `${AppConfigCollection}/{id}`, region: REGION },
  (event) => handleAppConfigWritten(event as AuditWrittenEvent),
);
