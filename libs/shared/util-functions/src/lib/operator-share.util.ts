import { FieldValue, Firestore, QueryDocumentSnapshot, QuerySnapshot } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';

import { AddressCollection, AddressModel, OrgCollection, PersonalRelCollection, PersonCollection, WorkrelCollection } from '@okr/shared-models';
import { OPERATOR_TENANT_ID, SYSTEM_TENANT } from '@okr/shared-util-core';

import { hasAllowedTenant } from './address-merge.util';
import { parseParentKey } from './address.util';

/** The demo tenant: its invented persons and orgs never reach the operator. */
const DEMO_TENANT_ID = 'okr';

/**
 * How long after its creation a person or org gets the operator tenant back when a write drops it.
 * The app writes whole models, so an edit of a copy loaded before the trigger ran carries the old tenants.
 * Later the operator may detach a record for good.
 */
export const OPERATOR_RESTORE_WINDOW_MS = 60 * 60 * 1000;

export type OperatorRelation = 'personalRel' | 'workrel';
type Data = Record<string, unknown>;

const tenantsOf = (data: Data | undefined): string[] => {
  const tenants = data?.['tenants'];
  return Array.isArray(tenants) ? tenants as string[] : [];
};

/** True when a record of these tenants belongs to the operator too but does not carry it yet. */
export function lacksOperatorTenant(tenants: readonly string[] | undefined): boolean {
  if (!Array.isArray(tenants) || tenants.includes(OPERATOR_TENANT_ID) || tenants.includes(SYSTEM_TENANT)) return false;
  return tenants.some((tenant) => tenant !== DEMO_TENANT_ID);
}

/** Whether this write of a person or org must add the operator tenant: a new record, or a fresh one that just lost it. */
export function shouldShareSubject(before: Data | undefined, after: Data | undefined, ageMs: number): boolean {
  if (!after || !lacksOperatorTenant(tenantsOf(after))) return false;
  if (!before) return true;
  return tenantsOf(before).includes(OPERATOR_TENANT_ID) && ageMs < OPERATOR_RESTORE_WINDOW_MS;
}

/**
 * The update that gives an address row to the operator, or undefined when it stays as it is. Postal rows follow
 * their parent's tenants elsewhere (spec 1.164). The operator only receives the row, it did not enter the value:
 * a row without `collectedBy` would count as collected by all its tenants, so the provenance is written down.
 */
export function operatorAddressPatch(row: Partial<AddressModel>, parentTenants: readonly string[]): Data | undefined {
  if (row.addressChannel === 'postal' || !parentTenants.includes(OPERATOR_TENANT_ID)) return undefined;
  if (!lacksOperatorTenant(row.tenants) || !hasAllowedTenant(row, parentTenants)) return undefined;
  const patch: Data = { tenants: FieldValue.arrayUnion(OPERATOR_TENANT_ID) };
  if (!Array.isArray(row.collectedBy)) patch['collectedBy'] = [...(row.tenants ?? [])];
  return patch;
}

/**
 * True when the last club left a row the operator only received: the club changed the value (which forks the row,
 * spec 1.193) or deleted it. Without this the operator would keep every outdated value next to the new one.
 */
export function isLeftoverOperatorRow(before: Partial<AddressModel> | undefined, after: Partial<AddressModel> | undefined): boolean {
  if (!before || !after || after.isArchived || after.addressChannel === 'postal') return false;
  const tenants = after.tenants ?? [];
  if (tenants.length !== 1 || tenants[0] !== OPERATOR_TENANT_ID) return false;
  const collectedBy = after.collectedBy ?? [];
  return (before.tenants ?? []).length > 1 && collectedBy.length > 0 && !collectedBy.includes(OPERATOR_TENANT_ID);
}

/** The document paths of both sides of a relation, or undefined when a side is missing. */
export function relationParties(kind: OperatorRelation, data: Data): [string, string] | undefined {
  const subjectKey = data['subjectKey'];
  const objectKey = data['objectKey'];
  if (typeof subjectKey !== 'string' || typeof objectKey !== 'string' || !subjectKey || !objectKey) return undefined;
  if (kind === 'personalRel') return [`${PersonCollection}/${subjectKey}`, `${PersonCollection}/${objectKey}`];
  const subjectCollection = data['subjectModelType'] === 'org' ? OrgCollection : PersonCollection;
  return [`${subjectCollection}/${subjectKey}`, `${OrgCollection}/${objectKey}`];
}

/** Adds the operator to a relation when both its sides are in the operator tenant. Returns whether it wrote. */
export async function shareRelationWithOperator(db: Firestore, kind: OperatorRelation, doc: QueryDocumentSnapshot): Promise<boolean> {
  const data = doc.data();
  const parties = lacksOperatorTenant(tenantsOf(data)) ? relationParties(kind, data) : undefined;
  if (!parties) return false;
  const snaps = await db.getAll(...parties.map((path) => db.doc(path)));
  if (!snaps.every((snap) => tenantsOf(snap.data()).includes(OPERATOR_TENANT_ID))) return false;
  await doc.ref.update({ tenants: FieldValue.arrayUnion(OPERATOR_TENANT_ID) });
  return true;
}

/** Adds the operator to a new address row when its person or org is in the operator tenant. Returns whether it wrote. */
export async function shareAddressWithOperator(db: Firestore, doc: QueryDocumentSnapshot): Promise<boolean> {
  const row = doc.data() as Partial<AddressModel>;
  const parsed = lacksOperatorTenant(row.tenants) ? parseParentKey(row.parentKey ?? '') : undefined;
  if (!parsed) return false;
  const parent = await db.collection(parsed.parentCollection).doc(parsed.parentId).get();
  const patch = operatorAddressPatch(row, tenantsOf(parent.data()));
  if (!patch) return false;
  await doc.ref.update(patch);
  return true;
}

/**
 * Adds the operator tenant to a new person or org, then to the addresses and relations written before that.
 * Those written later are handled by their own create trigger, which sees the parent already shared. So
 * whichever trigger runs first, no row is missed. Logs keys and counts only.
 */
export async function shareSubjectWithOperator(db: Firestore, modelType: 'person' | 'org', id: string): Promise<void> {
  const collection = modelType === 'person' ? PersonCollection : OrgCollection;
  await db.collection(collection).doc(id).update({ tenants: FieldValue.arrayUnion(OPERATOR_TENANT_ID) });

  const find = (name: string, field: string, value: string): Promise<QuerySnapshot> => db.collection(name).where(field, '==', value).get();
  const none = Promise.resolve(undefined);
  const [addresses, relSubject, relObject, workSubject, workObject] = await Promise.all([
    find(AddressCollection, 'parentKey', `${modelType}.${id}`),
    modelType === 'person' ? find(PersonalRelCollection, 'subjectKey', id) : none,
    modelType === 'person' ? find(PersonalRelCollection, 'objectKey', id) : none,
    find(WorkrelCollection, 'subjectKey', id),
    modelType === 'org' ? find(WorkrelCollection, 'objectKey', id) : none,
  ]);
  const results = await Promise.allSettled([
    ...addresses.docs.map((doc) => shareAddressWithOperator(db, doc)),
    ...[...(relSubject?.docs ?? []), ...(relObject?.docs ?? [])].map((doc) => shareRelationWithOperator(db, 'personalRel', doc)),
    ...[...workSubject.docs, ...(workObject?.docs ?? [])].map((doc) => shareRelationWithOperator(db, 'workrel', doc)),
  ]);
  const failed = results.filter((r) => r.status === 'rejected').length;
  const shared = results.filter((r) => r.status === 'fulfilled' && r.value).length;
  if (failed > 0) logger.error(`${modelType} ${id}: ${failed} linked row(s) not shared with the operator`);
  logger.info(`${modelType} ${id}: shared with the operator`, { linked: shared });
}
