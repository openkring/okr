// apps/functions/src/uhu/moderators.ts
//
// setUhuModerator / setUhuHelperPartner (spec 1.188, owner decisions Q4 and Q6): the OPERATOR alone grants the
// moderator role and marks a helper as a partner's. The rules deny every client write of `roles.uhuModerator`,
// `partnerKey` and `partnerName`, so these callables are the only writers. A moderator who is not the operator
// is refused here (checkOperatorTenant), on purpose.

import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

import { checkOperatorTenant } from '@okr/shared-util-functions';
import { OrgCollection, PartnerCollection, UhuHelperCollection } from '@okr/shared-models';

import { checkRateLimit } from '../matrix-simple/shared';
import { readKey, readText, REGION, requireAuthUid } from './shared';

import { onSecureCall } from '../_shared/secure-call';
/** `roles.uhuModerator` on every `users` doc of the person: `true`, or the field deleted (never `false`). */
export async function handleSetUhuModerator(request: CallableRequest<Record<string, unknown>>): Promise<{ ok: boolean }> {
  const uid = requireAuthUid(request);
  await checkOperatorTenant(request, 'setUhuModerator');
  checkRateLimit(uid, 'setUhuModerator', 30);
  const data = (request.data ?? {}) as Record<string, unknown>;
  const personKey = readKey(data['personKey'], 'personKey');
  if (typeof data['on'] !== 'boolean') throw new HttpsError('invalid-argument', 'on must be a boolean');

  const snap = await getFirestore().collection('users').where('personKey', '==', personKey).get();
  if (snap.docs.length === 0) throw new HttpsError('not-found', 'No user for this person.');
  // one atomic batch: a person with several users docs is never left half-granted
  const db = getFirestore();
  const batch = db.batch();
  for (const d of snap.docs) batch.update(d.ref, { 'roles.uhuModerator': data['on'] ? true : FieldValue.delete() });
  await batch.commit();
  return { ok: true };
}

/**
 * The moderators of every club, for the operator's list. A client cannot read them: the users rules let an admin
 * list only the users of their own tenant, and a moderator may sit in any club.
 */
export async function handleListUhuModerators(request: CallableRequest<Record<string, unknown>>): Promise<{ moderators: { personKey: string; name: string; tenantId: string }[] }> {
  const uid = requireAuthUid(request);
  await checkOperatorTenant(request, 'listUhuModerators');
  checkRateLimit(uid, 'listUhuModerators', 60);
  const snap = await getFirestore().collection('users').where('roles.uhuModerator', '==', true).get();
  const moderators = snap.docs.map((d) => {
    const u = d.data() as Record<string, unknown>;
    const tenants = Array.isArray(u['tenants']) ? (u['tenants'] as unknown[]) : [];
    return {
      personKey: String(u['personKey'] ?? ''),
      name: `${String(u['firstName'] ?? '')} ${String(u['lastName'] ?? '')}`.trim(),
      tenantId: String(tenants[0] ?? ''),
    };
  }).filter((m) => m.personKey);
  return { moderators };
}

/** The name shown for a partner: its org's name, else the partner's own name. */
export function partnerDisplayName(partner: Record<string, unknown>, org?: Record<string, unknown>): string {
  return String(org?.['name'] || partner['name'] || '');
}

/** An active partner that was not deleted: archiving (getDeletePatch) leaves `status` as it was. */
function isPickablePartner(partner: Record<string, unknown> | undefined): boolean {
  return !!partner && partner['status'] === 'active' && partner['isArchived'] !== true;
}

/** The active, non-archived partners for the operator's picker (spec 1.188): `{ partnerKey, name }`, sorted by name. */
export async function handleListUhuPartners(request: CallableRequest<Record<string, unknown>>): Promise<{ partners: { partnerKey: string; name: string }[] }> {
  const uid = requireAuthUid(request);
  await checkOperatorTenant(request, 'listUhuPartners');
  checkRateLimit(uid, 'listUhuPartners', 60);
  const db = getFirestore();
  const snap = await db.collection(PartnerCollection).where('status', '==', 'active').get();
  // isArchived is filtered here, not in the query: a legacy partner doc without the field must still be listed
  const docs = snap.docs.filter((d) => isPickablePartner(d.data() as Record<string, unknown>));
  const orgKeys = [...new Set(docs
    .map((d) => (d.data() as Record<string, unknown>)['orgKey'])
    .filter((k): k is string => typeof k === 'string' && k !== '' && !k.includes('/')))];
  const orgs = new Map<string, Record<string, unknown>>();
  if (orgKeys.length > 0) {
    const orgSnaps = await db.getAll(...orgKeys.map((k) => db.collection(OrgCollection).doc(k)));
    orgSnaps.forEach((o, i) => { const data = o.data(); if (data) orgs.set(orgKeys[i], data as Record<string, unknown>); });
  }
  const partners = docs.map((d) => {
    const partner = d.data() as Record<string, unknown>;
    const orgKey = typeof partner['orgKey'] === 'string' ? partner['orgKey'] : '';
    return { partnerKey: d.id, name: partnerDisplayName(partner, orgs.get(orgKey)) };
  }).sort((a, b) => a.name.localeCompare(b.name, 'de'));
  return { partners };
}

/** The partner mark of a helper: `''` clears; otherwise the partner must exist, be `active` and not archived. */
export async function handleSetUhuHelperPartner(request: CallableRequest<Record<string, unknown>>): Promise<{ ok: boolean }> {
  const uid = requireAuthUid(request);
  await checkOperatorTenant(request, 'setUhuHelperPartner');
  checkRateLimit(uid, 'setUhuHelperPartner', 30);
  const data = (request.data ?? {}) as Record<string, unknown>;
  const helperKey = readKey(data['helperKey'], 'helperKey');
  const partnerKey = readText(data['partnerKey'], 'partnerKey', { max: 200 }).trim();
  if (partnerKey.includes('/')) throw new HttpsError('invalid-argument', 'partnerKey is invalid');

  const db = getFirestore();
  const helperRef = db.collection(UhuHelperCollection).doc(helperKey);
  if (!(await helperRef.get()).exists) throw new HttpsError('not-found', 'Helper not found.');

  let partnerName = '';
  if (partnerKey) {
    const partner = (await db.collection(PartnerCollection).doc(partnerKey).get()).data();
    if (!partner || !isPickablePartner(partner)) throw new HttpsError('failed-precondition', 'partnerNotActive');
    const orgKey = typeof partner['orgKey'] === 'string' ? partner['orgKey'] : '';
    const org = orgKey && !orgKey.includes('/') ? (await db.collection(OrgCollection).doc(orgKey).get()).data() : undefined;
    partnerName = partnerDisplayName(partner, org);
  }
  await helperRef.update({ partnerKey, partnerName });
  return { ok: true };
}

export const setUhuModerator = onSecureCall('setUhuModerator', { cors: true, region: REGION, enforceAppCheck: true }, handleSetUhuModerator);
export const setUhuHelperPartner = onSecureCall('setUhuHelperPartner', { cors: true, region: REGION, enforceAppCheck: true }, handleSetUhuHelperPartner);
export const listUhuModerators = onSecureCall('listUhuModerators', { cors: true, region: REGION, enforceAppCheck: true }, handleListUhuModerators);
export const listUhuPartners = onSecureCall('listUhuPartners', { cors: true, region: REGION, enforceAppCheck: true }, handleListUhuPartners);
