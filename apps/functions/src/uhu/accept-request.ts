// apps/functions/src/uhu/accept-request.ts
//
// acceptUhuRequest (spec 1.188 §7, §8): the helper accepts a `requested` request; the function creates the
// DM (room.ts) and only then, in a transaction that re-checks the state, sets `accepted`, `answeredAt` and
// `matrixRoomId`. Idempotent: a request that already has a room returns it. A room made for a request that
// changed meanwhile (cancelled, or a concurrent accept that won) is deleted again, so the two persons never
// see a second, empty DM.

import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';

import { DateFormat, getTodayStr } from '@okr/shared-util-core';
import { UhuRequestCollection } from '@okr/shared-models';

import { checkRateLimit, matrixAdminToken, serverHostname } from '../matrix-simple/shared';
import { pushToPersons } from '../srv/push';
import { createUhuRoom, deleteUhuRoom, postUhuMessage } from './room';
import { bestEffort, readKey, REGION, requesterTenantOf, requireAuthUid, requireUhuCaller, toRequest, uhuRequestPath } from './shared';

import { onSecureCall } from '../_shared/secure-call';
const FN = 'acceptUhuRequest';

export async function handleAcceptUhuRequest(request: CallableRequest<Record<string, unknown>>): Promise<{ matrixRoomId: string }> {
  const uid = requireAuthUid(request);
  const caller = await requireUhuCaller(uid);
  checkRateLimit(uid, FN, 10);
  const key = readKey(request.data?.['key'], 'key');

  const db = getFirestore();
  const ref = db.collection(UhuRequestCollection).doc(key);
  const current = toRequest(key, (await ref.get()).data());
  if (current.helperPersonKey !== caller.personKey) throw new HttpsError('permission-denied', 'Only the helper accepts.');
  if (current.matrixRoomId) return { matrixRoomId: current.matrixRoomId };
  if (current.state !== 'requested') throw new HttpsError('failed-precondition', 'notRequested');

  // The requester's club only routes the push to their app; it never enters the room (ruling R12).
  const requesterTenant = await requesterTenantOf(current);
  const adminToken = matrixAdminToken.value();
  const roomId = await createUhuRoom({
    title: current.title,
    requesterPersonKey: current.requesterPersonKey,
    helperPersonKey: current.helperPersonKey,
    hostname: serverHostname(),
    adminToken,
  });

  let outcome: { roomId: string; won: boolean };
  try {
    outcome = await db.runTransaction(async (tx) => {
      const fresh = toRequest(key, (await tx.get(ref)).data());
      if (fresh.matrixRoomId) return { roomId: fresh.matrixRoomId, won: false };
      if (fresh.state !== 'requested' || fresh.helperPersonKey !== caller.personKey) {
        throw new HttpsError('failed-precondition', 'notRequested');
      }
      tx.update(ref, { state: 'accepted', answeredAt: getTodayStr(DateFormat.StoreDateTime), matrixRoomId: roomId });
      return { roomId, won: true };
    });
  } catch (err) {
    await deleteUhuRoom(roomId, adminToken, 'UHU-Anfrage ist nicht mehr offen');
    throw err;
  }
  if (!outcome.won) {
    await deleteUhuRoom(roomId, adminToken, 'UHU-Anfrage wurde schon angenommen');
    return { matrixRoomId: outcome.roomId };
  }

  await bestEffort(FN, 'first message', () => postUhuMessage(
    roomId, `UHU-Anfrage: ${current.title}\n${uhuRequestPath(key)}`, `uhu-accept-${key}`, adminToken,
  ));
  await bestEffort(FN, 'push', () => pushToPersons([current.requesterPersonKey], {
    source: 'uhu',
    type: 'uhu',
    tenantId: requesterTenant,
    title: 'Anfrage angenommen',
    body: `${current.helperName} hilft dir bei «${current.title}».`,
    url: uhuRequestPath(key),
    channelId: `uhu-${key}`,
  }, FN));
  return { matrixRoomId: roomId };
}

export const acceptUhuRequest = onSecureCall('acceptUhuRequest',
  { cors: true, region: REGION, enforceAppCheck: true, secrets: [matrixAdminToken] },
  handleAcceptUhuRequest,
);
