// apps/functions/src/uhu/moderators.ts
//
// setUhuModerator / setUhuHelperPartner (spec 1.188, owner decisions Q4 and Q6): the OPERATOR alone grants the
// moderator role and marks a helper as a partner's. The rules deny every client write of `roles.uhuModerator`,
// `partnerKey` and `partnerName`, so these callables are the only writers. A moderator who is not the operator
// is refused here (checkOperatorTenant), on purpose.

import { onCall, HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

import { checkOperatorTenant } from '@okr/shared-util-functions';
import { OrgCollection, PartnerCollection, UhuHelperCollection } from '@okr/shared-models';

import { checkRateLimit } from '../matrix-simple/shared';
import { readKey, readText, REGION, requireAuthUid } from './shared';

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
  await Promise.all(snap.docs.map((d) => (d.ref as { update(data: Record<string, unknown>): Promise<unknown> }).update({
    'roles.uhuModerator': data['on'] ? true : FieldValue.delete(),
  })));
  return { ok: true };
}

/** The partner mark of a helper: `''` clears; otherwise the partner must exist and be `active`. */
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
    if (!partner || partner['status'] !== 'active') throw new HttpsError('failed-precondition', 'partnerNotActive');
    const orgKey = typeof partner['orgKey'] === 'string' ? partner['orgKey'] : '';
    const org = orgKey && !orgKey.includes('/') ? (await db.collection(OrgCollection).doc(orgKey).get()).data() : undefined;
    partnerName = String(org?.['name'] || partner['name'] || '');
  }
  await helperRef.update({ partnerKey, partnerName });
  return { ok: true };
}

export const setUhuModerator = onCall({ cors: true, region: REGION, enforceAppCheck: true }, handleSetUhuModerator);
export const setUhuHelperPartner = onCall({ cors: true, region: REGION, enforceAppCheck: true }, handleSetUhuHelperPartner);
