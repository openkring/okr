/**
 * The one exception 1.188 («Users help users», spec §8, O12) makes to the ad-hoc video calls of 1.187:
 * the requester and the helper of an `accepted` UHU request may call each other across clubs, without the
 * `video` add-on in either club. Everything that decides it lives here; `video-call.ts` only asks.
 *
 * A UHU call is an ordinary call document with two extras: `tenants` = [caller's club, callee's club]
 * (the callee's app finds it by its own tenant) and `uhuRequestKey`. Its room is `uhu-<requestKey>`.
 * Nothing here runs unless the client names a `uhuRequestKey`; without it every callable behaves as before.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { UhuRequestCollection, UhuRequestModel, type CallModel } from '@okr/shared-models';
import type { VideoCallRefusal } from '@okr/video-util';
import { helperTenantOf, requesterTenantOf } from '../uhu/shared';

/** A call document of a UHU request carries the request key; every other call has none. */
export type UhuCall = CallModel & { uhuRequestKey?: string };

export const uhuRequestKeyOf = (call: CallModel): string | undefined => {
  const key = (call as UhuCall).uhuRequestKey;
  return typeof key === 'string' && key.length > 0 ? key : undefined;
};

/** The Jitsi room of a UHU call: derived from the request, not from either club. */
export const uhuRoomName = (requestKey: string): string => `uhu-${requestKey}`;

/** The key as a Jitsi room name: the request key is a document id, so anything outside [A-Za-z0-9_-] is dropped. */
export const isRoomSafeKey = (key: string): boolean => /^[A-Za-z0-9_-]{1,200}$/.test(key);

/**
 * Whether `personKey` may take part in a call of this request. 'invalid' when the request does not exist
 * (or its key cannot be a room), 'not-participant' for anybody but the two parties, 'ended' once the
 * request is no longer `accepted`. On success the other party.
 */
export async function checkUhuParty(
  db: Firestore, requestKey: string, personKey: string,
): Promise<{ ok: true; request: UhuRequestModel; otherPersonKey: string } | { ok: false; reason: VideoCallRefusal }> {
  if (!isRoomSafeKey(requestKey)) return { ok: false, reason: 'invalid' };
  const snap = await db.collection(UhuRequestCollection).doc(requestKey).get();
  if (!snap.exists) return { ok: false, reason: 'invalid' };
  const request = Object.assign(new UhuRequestModel(), snap.data(), { okey: requestKey });
  const { requesterPersonKey, helperPersonKey } = request;
  if (!requesterPersonKey || !helperPersonKey) return { ok: false, reason: 'invalid' };
  if (personKey !== requesterPersonKey && personKey !== helperPersonKey) return { ok: false, reason: 'not-participant' };
  if (request.state !== 'accepted') return { ok: false, reason: 'ended' };
  return { ok: true, request, otherPersonKey: personKey === requesterPersonKey ? helperPersonKey : requesterPersonKey };
}

/** The club of the other party (the request's tenant for 2LS, else their `users` doc). '' when unknown. */
export function calleeTenantOf(request: UhuRequestModel, callerPersonKey: string): Promise<string> {
  return callerPersonKey === request.requesterPersonKey ? helperTenantOf(request) : requesterTenantOf(request);
}
