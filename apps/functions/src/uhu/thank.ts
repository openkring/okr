// apps/functions/src/uhu/thank.ts
//
// thankUhuHelp (spec 1.188 §9): once per request, by the requester, after the help is finished. Sets
// `thankedAt` and the helper's `thanksCount` in one transaction (the counters are function-only). Thanks are
// not anonymous: the optional note goes into the DM as a bot message and the helper gets a push.

import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

import { DateFormat, getTodayStr } from '@okr/shared-util-core';
import { UhuHelperCollection, UhuRequestCollection } from '@okr/shared-models';
import { UHU_THANKS_MAX } from '@okr/social-uhu-util';

import { checkRateLimit, matrixAdminToken } from '../matrix-simple/shared';
import { pushToPersons } from '../srv/push';
import { postUhuMessage } from './room';
import {
  bestEffort, helperTenantOf, readKey, readText, REGION, requireAuthUid, requireUhuCaller, toRequest,
  UHU_FINISHED_STATES, uhuRequestPath,
} from './shared';

import { onSecureCall } from '../_shared/secure-call';
const FN = 'thankUhuHelp';

export function thanksMessage(requesterName: string, note: string): string {
  const who = requesterName || 'Die anfragende Person';
  return note.trim() ? `${who} sagt danke: ${note.trim()}` : `${who} sagt danke.`;
}

export async function handleThankUhuHelp(request: CallableRequest<Record<string, unknown>>): Promise<{ ok: boolean }> {
  const uid = requireAuthUid(request);
  const caller = await requireUhuCaller(uid);
  checkRateLimit(uid, FN, 10);
  const key = readKey(request.data?.['key'], 'key');
  const note = readText(request.data?.['note'], 'note', { max: UHU_THANKS_MAX });

  const db = getFirestore();
  const ref = db.collection(UhuRequestCollection).doc(key);
  const thanked = await db.runTransaction(async (tx) => {
    const r = toRequest(key, (await tx.get(ref)).data());
    if (r.requesterPersonKey !== caller.personKey) throw new HttpsError('permission-denied', 'Only the requester thanks.');
    if (!(UHU_FINISHED_STATES as readonly string[]).includes(r.state)) throw new HttpsError('failed-precondition', 'notFinished');
    if (r.thankedAt) throw new HttpsError('failed-precondition', 'alreadyThanked');
    const helperRef = db.collection(UhuHelperCollection).doc(r.helperKey);
    const helperExists = r.helperKey ? (await tx.get(helperRef)).exists : false;
    tx.update(ref, { thankedAt: getTodayStr(DateFormat.StoreDateTime) });
    if (helperExists) tx.update(helperRef, { thanksCount: FieldValue.increment(1) });
    return r;
  });

  if (thanked.matrixRoomId) {
    await bestEffort(FN, 'chat message', () => postUhuMessage(
      thanked.matrixRoomId, thanksMessage(thanked.requesterName, note), `uhu-thanks-${key}`, matrixAdminToken.value(),
    ));
  }
  const helperTenant = await helperTenantOf(thanked);
  await bestEffort(FN, 'push', () => pushToPersons([thanked.helperPersonKey], {
    source: 'uhu',
    type: 'uhu',
    tenantId: helperTenant,
    title: 'Danke für deine Hilfe',
    body: thanksMessage(thanked.requesterName, note),
    url: uhuRequestPath(key),
    channelId: `uhu-${key}`,
  }, FN));
  return { ok: true };
}

export const thankUhuHelp = onSecureCall('thankUhuHelp',
  { cors: true, region: REGION, enforceAppCheck: true, secrets: [matrixAdminToken] },
  handleThankUhuHelp,
);
