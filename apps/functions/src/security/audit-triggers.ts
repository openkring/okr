// Role, group-admin and security-settings changes (spec 1.228 §4.6, rules P1–P4; §4.7, T7).
//
// Four `…WithAuthContext` Firestore triggers make every such change visible; the Firestore rules stay the
// control, the triggers never block and never throw (a retry would log twice):
// - `securityUserWritten` (users/{uid}): a change of the true `roles` records a `roleChange` activity of the
//   target and raises `roleChanged` (details: target, before, after, added, removed, by). A change through the op
//   setUserRoles is written by the service account; role-writer.ts tells which admin asked for it.
// - `securityGroupWritten` (groups/{groupId}): the same on `admins[].key`, as `groupAdminChange` /
//   `groupAdminChanged` with the group key as subject.
// - `securityResponsibilityWritten` (responsibilities/{id}): a new `responsibleAvatar.key` on the
//   `payment_approver` responsibility is a role change of `paymentApprover` (subject: the responsibility).
// - `securityAppConfigWritten` (app-config/{id}): a change of `security` is a `securityConfig` admin action
//   (T7) with the old and new settings (allowed countries, alert severity: no secrets).
//
// Payment fraud (§8a, F1 and F3):
// - `securityAddressWritten` (addresses/{id}, channel `bankaccount` only: a new or changed IBAN) and
//   `securityBillWritten` (bills/{id}: a new `creditorIban` after the create) record a `bankDetailChange` activity with
//   `details.ibanHash` (never the IBAN) and no event; payment-check.ts matches a later payment to it (F1).
// - `securityAccountingConfigWritten` (accounting-configs/{id}): a change of `accountingBackend` records an
//   `accountingBackendChange` and always raises `paymentFraud` with `accountingBackend` (F3, 60).
//
// Ransomware (§4.9, W1–W3 and W9): the two above and `securityPersonWritten`, `securityDocumentWritten` (docs),
// `securityJournalWritten` (bookings, the accounting journal) and `securityTripWritten` hand every write to
// `recordWrite` (wipe-check.ts), which counts per writer. The count and the IBAN check run side by side: neither
// waits for the other, and neither stops it.
//
// Mass mailing (§8a, M1–M2): `securityMailJobCreated` (mailJobs/{id}, created by a user) hands the job's unique
// recipient count to `recordMassMailing` (mailing-check.ts); no address, subject or body is kept.
//
// Every trigger but the counting ones returns before any Firestore read when its field did not change (users/{uid}
// is written on every sign-in). The docs do not say which authType a signed-in client write carries ('app_user', 'api_key', 'user' or 'unknown'),
// so every writer whose type is not on NON_USER_AUTH_TYPES and whose id is not an email is scored as a user (fail
// closed); one without a users/{uid} doc is still scored and flagged `details.writerNoUserDoc`. Any other
// writer is logged as `<authType>:<authId>` (an email-shaped id hashed) and raises `info` with score 0. Every
// activity and event carries `details.authType`, so the runtime value can be confirmed. A repeated delivery
// of the same CloudEvent records nothing twice (activity id from `event.id`).
import { logger } from 'firebase-functions/v2';
import type { Change } from 'firebase-functions/v2';
import { onDocumentCreatedWithAuthContext, onDocumentWrittenWithAuthContext } from 'firebase-functions/v2/firestore';
import type { DocumentSnapshot, FirestoreAuthEvent, QueryDocumentSnapshot } from 'firebase-functions/v2/firestore';
import { evaluateRoleRules, TRIGGER_RULE_SCORES } from '@okr/security-event-util';
import {
  AccountingConfigCollection, AddressCollection, AppConfigCollection, BillCollection, BookingCollection, DocumentCollection,
  GroupCollection, PersonCollection, ResponsibilityCollection, TripCollection, UserCollection,
} from '@okr/shared-models';
import type { SecurityEventType } from '@okr/shared-models';
import { safeErrorCode } from '../_shared/error-code';
import { groupAdminKeys } from '../group/group-admin-keys';
import { checkActivity, loadActorContext } from './activity-check';
import type { CheckedActivity, CheckOptions, Decide } from './activity-check';
import { hash16 } from './counters';
import { recordAdminAction } from './admin-action';
import { EMPTY_GEO } from './geo';
import { recordMassMailing, uniqueRecipientCount } from './mailing-check';
import { BANK_DETAIL_CHANGE, ibanHashOf } from './payment-check';
import { MAX_ID } from './limits';
import { roleWriterOf, trueRoles } from './role-writer';
import { recordWrite } from './wipe-check';
import { securityCanaries } from './canaries';
import { writerOf } from './writer';

export { writerOf } from './writer';

const REGION = 'europe-west6';
const PAYMENT_APPROVER = 'payment_approver';
const PAYMENT_APPROVER_ROLE = 'paymentApprover';

type Data = Record<string, unknown>;
export type AuditWrittenEvent = FirestoreAuthEvent<Change<DocumentSnapshot> | undefined, Record<string, string>>;
export type AuditCreatedEvent = FirestoreAuthEvent<QueryDocumentSnapshot | undefined, Record<string, string>>;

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

/** The activity id of a CloudEvent (`audit_<hash16(event.id)>`), so a redelivery records and raises nothing. */
const activityIdOf = (event: AuditWrittenEvent): string | undefined =>
  typeof event.id === 'string' && event.id ? `audit_${hash16(event.id)}` : undefined;

/** checkActivity options: one activity per CloudEvent. */
const onceOptions = (event: AuditWrittenEvent): CheckOptions => {
  const id = activityIdOf(event);
  return { geo: EMPTY_GEO, ...(id ? { id, onIdTaken: async () => undefined } : {}) };
};

const authTypeOf = (event: Pick<AuditWrittenEvent, 'authType'>): string => String(event.authType ?? '') || 'unknown';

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
  /** the admin behind a write by one of our functions (role-writer.ts), judged like a write by that user */
  writerUid?: string;
}

/** Records a role / group-admin change and raises its event (always; `info` unless P1–P4 fire). Never throws. */
async function recordRoleChange(c: RoleChange, event: AuditWrittenEvent): Promise<void> {
  const authType = authTypeOf(event);
  const w = c.writerUid ? { writer: c.writerUid, isUser: true } : writerOf(authType, event.authId);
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
    // a missing users doc is itself suspicious: scored all the same, and flagged
    const details = writer.userExists === false ? { writerNoUserDoc: 'true' } : undefined;
    return { type: c.eventType, rules: r.rules, score: r.score, raise, ...(details ? { details } : {}) };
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
    const writerUid = writerOf(authTypeOf(event), event.authId).isUser
      ? undefined : await roleWriterOf(uid, roles(after), event.data?.after.updateTime);
    await recordRoleChange({
      activityType: 'roleChange', eventType: 'roleChanged', isGroup: false, subject: uid, target: uid,
      tenantId: tenantOf(before, after), added, removed,
      before: trueRoles(roles(before)).join(','), after: trueRoles(roles(after)).join(','),
      isSelf: (writerUid) => writerUid === uid,
      // a function creating an account with only 'registered' is provisioning: recorded, not raised
      raise: (isUser) => isUser || !!before || removed.length > 0 || added.some((r) => r !== 'registered'),
      functionName: 'securityUserWritten',
      ...(writerUid ? { writerUid } : {}),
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

/**
 * The logged settings of `app-config.security` (allowed countries, alert severity, blocking of foreign sign-ins when set: no secrets),
 * stable JSON.
 */
export function securitySettingsOf(config: Data | undefined): string {
  const security = config?.['security'] as Data | undefined;
  const block = security?.['blockForeignSignIn'];
  return stableJson({
    allowedCountries: security?.['allowedCountries'] ?? null, alertSeverity: security?.['alertSeverity'] ?? null,
    ...(block === undefined ? {} : { blockForeignSignIn: block }),
  });
}

/** app-config/{id}: a change of `security` (stable JSON) is the admin action `securityConfig` (T7). */
export async function handleAppConfigWritten(event: AuditWrittenEvent): Promise<void> {
  await safely('securityAppConfigWritten', async () => {
    const before = securitySettingsOf(dataOf(event.data?.before));
    const after = securitySettingsOf(dataOf(event.data?.after));
    if (before === after) return;
    const authType = authTypeOf(event);
    const w = writerOf(authType, event.authId);
    const id = activityIdOf(event);
    await recordAdminAction({
      action: 'securityConfig', byUid: w.writer, tenantId: event.params['id'] ?? '', targetUid: '',
      before, after, authType: authType.slice(0, 32), ip: '', userAgent: '', functionName: 'securityAppConfigWritten',
      ...(id ? { id } : {}),
    });
  });
}

/** The time of the write, not of its processing; now when the event carries none. */
const writtenAt = (event: AuditWrittenEvent): Date => {
  const ms = Date.parse(String(event.time ?? ''));
  return Number.isNaN(ms) ? new Date() : new Date(ms);
};

/** Counts a write of `collection/{id}` for its writer (W1–W3) and checks it against the canaries (W9). Never throws. */
async function countWrite(event: AuditWrittenEvent, collection: string, name: string): Promise<void> {
  await safely(name, () => recordWrite({
    collection, docId: event.params['id'] ?? '', before: dataOf(event.data?.before), after: dataOf(event.data?.after),
    authType: authTypeOf(event), authId: event.authId, at: writtenAt(event),
  }));
}

/** persons/{id}: counted only. */
export const handlePersonWritten = (event: AuditWrittenEvent): Promise<void> => countWrite(event, PersonCollection, 'securityPersonWritten');

/** docs/{id}: counted only. */
export const handleDocumentWritten = (event: AuditWrittenEvent): Promise<void> =>
  countWrite(event, DocumentCollection, 'securityDocumentWritten');

/** bookings/{id}, the accounting journal: counted only. */
export const handleJournalWritten = (event: AuditWrittenEvent): Promise<void> => countWrite(event, BookingCollection, 'securityJournalWritten');

/** trips/{id}: counted only. */
export const handleTripWritten = (event: AuditWrittenEvent): Promise<void> => countWrite(event, TripCollection, 'securityTripWritten');

const BANK_ACCOUNT_CHANNEL = 'bankaccount';

/** Records a new IBAN of `collection/id` as a `bankDetailChange` (its hash only; no event). */
async function recordBankDetailChange(
  event: AuditWrittenEvent, collection: string, before: Data | undefined, after: Data | undefined, ibanHash: string,
  functionName: string,
): Promise<void> {
  const authType = authTypeOf(event);
  const w = writerOf(authType, event.authId);
  const tenantId = tenantOf(before, after);
  const activity: CheckedActivity = {
    type: BANK_DETAIL_CHANGE,
    tenants: tenantId ? [tenantId] : [],
    uid: w.isUser ? w.writer : '',
    at: new Date().toISOString(),
    ip: '',
    userAgent: '',
    functionName,
    target: `${collection}/${event.params['id'] ?? ''}`.slice(0, MAX_ID),
    details: { ibanHash, collection, by: w.writer, authType: authType.slice(0, 32) },
  };
  await checkActivity(activity, '', () => ({ type: 'paymentFraud', rules: [], score: 0, raise: false }), onceOptions(event));
}

/** The IBAN of an address: its `iban` on the `bankaccount` channel, '' on any other. Pure. */
const addressIbanOf = (d: Data | undefined): string =>
  d?.['addressChannel'] === BANK_ACCOUNT_CHANNEL && typeof d['iban'] === 'string' ? d['iban'] : '';

/** addresses/{id}: every write is counted, and a changed IBAN of a `bankaccount` address is recorded. */
export async function handleAddressWritten(event: AuditWrittenEvent): Promise<void> {
  await Promise.all([countWrite(event, AddressCollection, 'securityAddressWritten'), recordAddressIban(event)]);
}

/** A changed IBAN of a `bankaccount` address (any other channel returns at once). */
async function recordAddressIban(event: AuditWrittenEvent): Promise<void> {
  await safely('securityAddressWritten', async () => {
    const before = dataOf(event.data?.before);
    const after = dataOf(event.data?.after);
    if (before?.['addressChannel'] !== BANK_ACCOUNT_CHANNEL && after?.['addressChannel'] !== BANK_ACCOUNT_CHANNEL) return;
    const oldHash = ibanHashOf(addressIbanOf(before));
    const newHash = ibanHashOf(addressIbanOf(after));
    // a removed IBAN cannot redirect a payment; a new one on a person or org can (also on a create)
    if (!newHash || oldHash === newHash) return;
    await recordBankDetailChange(event, AddressCollection, before, after, newHash, 'securityAddressWritten');
  });
}

/** bills/{id}: every write is counted, and a new `creditorIban` on an existing bill is recorded. */
export async function handleBillWritten(event: AuditWrittenEvent): Promise<void> {
  await Promise.all([countWrite(event, BillCollection, 'securityBillWritten'), recordBillIban(event)]);
}

/** A new `creditorIban` on an existing bill (the IBAN a bill is created with is not a change). */
async function recordBillIban(event: AuditWrittenEvent): Promise<void> {
  await safely('securityBillWritten', async () => {
    const before = dataOf(event.data?.before);
    const after = dataOf(event.data?.after);
    const ibanOf = (d: Data | undefined): string => (typeof d?.['creditorIban'] === 'string' ? d['creditorIban'] : '');
    const oldHash = ibanHashOf(ibanOf(before));
    const newHash = ibanHashOf(ibanOf(after));
    // a bill created with its IBAN (from the QR slip) is paid within days: only that first IBAN is exempt; any
    // later new IBAN counts, a cleared one set again included
    if (!before || !newHash || oldHash === newHash) return;
    await recordBankDetailChange(event, BillCollection, before, after, newHash, 'securityBillWritten');
  });
}

/** accounting-configs/{id}: a changed `accountingBackend` raises `paymentFraud` with F3 accountingBackend (60). */
export async function handleAccountingConfigWritten(event: AuditWrittenEvent): Promise<void> {
  await safely('securityAccountingConfigWritten', async () => {
    const before = dataOf(event.data?.before);
    const after = dataOf(event.data?.after);
    const backendOf = (d: Data | undefined): string =>
      (typeof d?.['accountingBackend'] === 'string' ? d['accountingBackend'] : '').slice(0, 32);
    const oldBackend = backendOf(before);
    const newBackend = backendOf(after);
    if (oldBackend === newBackend) return;
    const authType = authTypeOf(event);
    const w = writerOf(authType, event.authId);
    // the doc id is the books (accountingTenantId); the app tenant comes from the doc's tenants[]
    const books = (event.params['id'] ?? '').slice(0, MAX_ID);
    const tenantId = tenantOf(before, after);
    const activity: CheckedActivity = {
      type: 'accountingBackendChange',
      tenants: tenantId ? [tenantId] : [],
      uid: w.writer,
      at: new Date().toISOString(),
      ip: '',
      userAgent: '',
      functionName: 'securityAccountingConfigWritten',
      target: `${AccountingConfigCollection}/${books}`.slice(0, MAX_ID),
      details: { books, before: oldBackend, after: newBackend, by: w.writer, authType: authType.slice(0, 32) },
    };
    const decide: Decide = () => ({
      type: 'paymentFraud', rules: ['accountingBackend'], score: TRIGGER_RULE_SCORES.accountingBackend, raise: true,
    });
    await checkActivity(activity, '', decide, onceOptions(event));
  });
}

const MAIL_JOBS = 'mailJobs';

/**
 * mailJobs/{id}: a job a user wrote directly (privileged / memberAdmin, firestore.rules) adds its unique
 * to/cc/bcc/personal addresses to the sender's count; at MASS_MAILING_MIN, alone or as the window total, it is a
 * mass mailing (M1–M2, mailing-check.ts). A job written
 * by a function (onMailing, sendGroupEmail) records nothing here: it is logged at its source.
 */
export async function handleMailJobCreated(event: AuditCreatedEvent): Promise<void> {
  await safely('securityMailJobCreated', async () => {
    const authType = authTypeOf(event);
    const w = writerOf(authType, event.authId);
    if (!w.isUser) return;
    const job = dataOf(event.data);
    if (!job) return;
    // every job counts toward the sender's hourly total; recordMassMailing judges at MASS_MAILING_MIN or on the crossing
    await recordMassMailing({
      uid: w.writer, tenantId: tenantOf(undefined, job), recipients: uniqueRecipientCount(job['to'], job['cc'], job['bcc'], job['personal']),
      channel: 'mailJob', ip: '', userAgent: '', functionName: 'securityMailJobCreated', key: event.params['id'] ?? '', authType,
      geo: EMPTY_GEO,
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

export const securityAddressWritten = onDocumentWrittenWithAuthContext(
  { document: `${AddressCollection}/{id}`, region: REGION, secrets: [securityCanaries] },
  (event) => handleAddressWritten(event as AuditWrittenEvent),
);

export const securityBillWritten = onDocumentWrittenWithAuthContext(
  { document: `${BillCollection}/{id}`, region: REGION, secrets: [securityCanaries] },
  (event) => handleBillWritten(event as AuditWrittenEvent),
);

export const securityPersonWritten = onDocumentWrittenWithAuthContext(
  { document: `${PersonCollection}/{id}`, region: REGION, secrets: [securityCanaries] },
  (event) => handlePersonWritten(event as AuditWrittenEvent),
);

export const securityDocumentWritten = onDocumentWrittenWithAuthContext(
  { document: `${DocumentCollection}/{id}`, region: REGION, secrets: [securityCanaries] },
  (event) => handleDocumentWritten(event as AuditWrittenEvent),
);

export const securityJournalWritten = onDocumentWrittenWithAuthContext(
  { document: `${BookingCollection}/{id}`, region: REGION, secrets: [securityCanaries] },
  (event) => handleJournalWritten(event as AuditWrittenEvent),
);

export const securityTripWritten = onDocumentWrittenWithAuthContext(
  { document: `${TripCollection}/{id}`, region: REGION, secrets: [securityCanaries] },
  (event) => handleTripWritten(event as AuditWrittenEvent),
);

export const securityAccountingConfigWritten = onDocumentWrittenWithAuthContext(
  { document: `${AccountingConfigCollection}/{id}`, region: REGION },
  (event) => handleAccountingConfigWritten(event as AuditWrittenEvent),
);

export const securityMailJobCreated = onDocumentCreatedWithAuthContext(
  { document: `${MAIL_JOBS}/{id}`, region: REGION },
  (event) => handleMailJobCreated(event as AuditCreatedEvent),
);
