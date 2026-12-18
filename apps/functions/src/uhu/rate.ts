// apps/functions/src/uhu/rate.ts
//
// rateUhuHelp (spec 1.188 §9): the requester rates a finished request once. Anonymous by construction:
//   - «already rated» is the functions-only document `uhu-rated/{sha256(requestKey + UHU_RATING_SECRET)}`, an
//     empty document — no time, no key, no person; without the secret nobody can tell which request it marks;
//   - the rating goes to the functions-only queue `uhu-rating-queue` with helper, scope, stars, text, topic, month
//     and the queue date only — never the request key, the requester or a time of day. The scope (`tenants`) is
//     `['uhu']` for a 1LS request and the club for a 2LS one: a 2LS rating stays inside its club (§13). The nightly job publishes
//     the queue in batches (uhuMaintenance), so neither counters nor createTime line up with one request;
//   - nothing is written to the request, which the helper can read.
// getUhuRequestState tells the requester (only) whether their request is rated, for the «Bewerten» action.

import { createHash } from 'node:crypto';
import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';

import { DateFormat, getTodayStr } from '@okr/shared-util-core';
import { UhuRatedCollection, UhuRatingQueueCollection, UhuRequestCollection, type UhuRequestModel } from '@okr/shared-models';
import { ratingMonth, UHU_RATING_TEXT_MAX, uhuRatingScope } from '@okr/social-uhu-util';

import { checkRateLimit } from '../matrix-simple/shared';
import { readKey, readText, REGION, requireAuthUid, requireUhuCaller, toRequest, UHU_FINISHED_STATES, uhuRatingSecret, type UhuCaller } from './shared';

import { onSecureCall } from '../_shared/secure-call';
/** The marker id of a request: hex sha256 of the request key followed by the secret. */
export function ratedMarkerId(requestKey: string, secret: string): string {
  if (!secret) throw new HttpsError('internal', 'Rating secret is not configured.');
  return createHash('sha256').update(requestKey + secret).digest('hex');
}

export function readStars(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 5) {
    throw new HttpsError('invalid-argument', 'stars must be 1 to 5');
  }
  return value;
}

/** The request, readable only by its requester. */
async function requesterOnly(key: string, caller: UhuCaller): Promise<UhuRequestModel> {
  const r = toRequest(key, (await getFirestore().collection(UhuRequestCollection).doc(key).get()).data());
  if (r.requesterPersonKey !== caller.personKey) throw new HttpsError('permission-denied', 'Only the requester rates.');
  return r;
}

export async function handleRateUhuHelp(request: CallableRequest<Record<string, unknown>>): Promise<{ ok: boolean }> {
  const uid = requireAuthUid(request);
  const caller = await requireUhuCaller(uid);
  checkRateLimit(uid, 'rateUhuHelp', 10);
  const key = readKey(request.data?.['key'], 'key');
  const stars = readStars(request.data?.['stars']);
  const text = readText(request.data?.['text'], 'text', { max: UHU_RATING_TEXT_MAX }).trim();

  const r = await requesterOnly(key, caller);
  if (!(UHU_FINISHED_STATES as readonly string[]).includes(r.state)) throw new HttpsError('failed-precondition', 'notFinished');
  let tenants: string[];
  try {
    tenants = uhuRatingScope(r.level, r.tenants?.[0] ?? '');
  } catch {
    throw new HttpsError('failed-precondition', 'Request has no club.');
  }

  const db = getFirestore();
  const markerRef = db.collection(UhuRatedCollection).doc(ratedMarkerId(key, uhuRatingSecret.value()));
  const queueRef = db.collection(UhuRatingQueueCollection).doc();
  await db.runTransaction(async (tx) => {
    if ((await tx.get(markerRef)).exists) throw new HttpsError('failed-precondition', 'alreadyRated');
    tx.create(markerRef, {});
    tx.create(queueRef, {
      helperKey: r.helperKey,
      tenants,
      stars,
      text,
      topicKey: r.topicKey,
      month: ratingMonth(getTodayStr(DateFormat.StoreDateTime)),
      queuedAt: getTodayStr(),
    });
  });
  return { ok: true };
}

export async function handleGetUhuRequestState(request: CallableRequest<Record<string, unknown>>): Promise<{ isRated: boolean }> {
  const uid = requireAuthUid(request);
  const caller = await requireUhuCaller(uid);
  checkRateLimit(uid, 'getUhuRequestState', 30);
  const key = readKey(request.data?.['key'], 'key');
  await requesterOnly(key, caller);
  const marker = await getFirestore().collection(UhuRatedCollection).doc(ratedMarkerId(key, uhuRatingSecret.value())).get();
  return { isRated: marker.exists };
}

export const rateUhuHelp = onSecureCall('rateUhuHelp',
  { cors: true, region: REGION, enforceAppCheck: true, secrets: [uhuRatingSecret] },
  handleRateUhuHelp,
);

export const getUhuRequestState = onSecureCall('getUhuRequestState',
  { cors: true, region: REGION, enforceAppCheck: true, secrets: [uhuRatingSecret] },
  handleGetUhuRequestState,
);
