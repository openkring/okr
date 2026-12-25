// apps/functions/src/uhu/library.ts
//
// Help library (spec 1.188 phase B, §9/§10): readers thank and rate a published entry, once each.
//   - «already thanked / rated» reuses the phase A marker collection `uhu-rated` with distinct hash inputs
//     (`entry-thanks:<key>:<personKey>` and `entry-rate:<key>:<personKey>`, salted with UHU_RATING_SECRET): an
//     empty document, no key, no person, no time — so no new collection.
//   - thankUhuEntry increments the entry's `thanksCount` (function-only counter) and pushes the author.
//   - rateUhuEntry queues `{ entryKey, stars, text, topicKey, month, queuedAt }` in `uhu-rating-queue` — no reader
//     key. The nightly uhuMaintenance publishes it as an anonymous UhuRatingModel and moves the entry's counters.
//   - getUhuEntryState tells the caller whether THEY have rated / thanked the entry (the view's actions).
// Refused: a missing, unpublished (draft or hidden) or archived entry, and the author on their own entry.
// The marker and the counter / queue change are written in one transaction.

import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

import { DateFormat, getTodayStr } from '@okr/shared-util-core';
import { UhuLibraryCollection, UhuLibraryEntryModel, UhuRatedCollection, UhuRatingQueueCollection } from '@okr/shared-models';
import { ratingMonth, UHU_RATING_TEXT_MAX, UHU_THANKS_MAX } from '@okr/social-uhu-util';

import { checkRateLimit } from '../matrix-simple/shared';
import { pushToPersons } from '../srv/push';
import { ratedMarkerId, readStars } from './rate';
import {
  bestEffort, readKey, readText, REGION, requireAuthUid, requireUhuCaller, tenantOfPerson, uhuLibraryEntryPath,
  uhuRatingSecret, type UhuCaller,
} from './shared';

import { onSecureCall } from '../_shared/secure-call';
/** The marker id of «this person rated this entry». */
export function entryRateMarkerId(entryKey: string, personKey: string, secret: string): string {
  return ratedMarkerId(`entry-rate:${entryKey}:${personKey}`, secret);
}

/** The marker id of «this person thanked for this entry». */
export function entryThanksMarkerId(entryKey: string, personKey: string, secret: string): string {
  return ratedMarkerId(`entry-thanks:${entryKey}:${personKey}`, secret);
}

/** The entry doc (with okey), or `not-found`. */
export function toEntry(key: string, data: Record<string, unknown> | undefined): UhuLibraryEntryModel {
  if (!data) throw new HttpsError('not-found', 'Entry not found.');
  return Object.assign(new UhuLibraryEntryModel(), data, { okey: key });
}

/** A reader may thank and rate a published, not archived entry of someone else. */
export function assertReaderMayReact(entry: UhuLibraryEntryModel, caller: UhuCaller): void {
  if (entry.state !== 'published' || entry.isArchived === true) throw new HttpsError('failed-precondition', 'notPublished');
  if (entry.authorPersonKey === caller.personKey) throw new HttpsError('permission-denied', 'ownEntry');
}

export function entryThanksMessage(title: string, note: string): string {
  return note.trim() ? `Zu «${title}»: ${note.trim()}` : `Jemand hat sich für «${title}» bedankt.`;
}

export async function handleThankUhuEntry(request: CallableRequest<Record<string, unknown>>): Promise<{ ok: boolean }> {
  const uid = requireAuthUid(request);
  const caller = await requireUhuCaller(uid);
  checkRateLimit(uid, 'thankUhuEntry', 10);
  const key = readKey(request.data?.['key'], 'key');
  const note = readText(request.data?.['note'], 'note', { max: UHU_THANKS_MAX });

  const db = getFirestore();
  const entryRef = db.collection(UhuLibraryCollection).doc(key);
  const markerRef = db.collection(UhuRatedCollection).doc(entryThanksMarkerId(key, caller.personKey, uhuRatingSecret.value()));
  const entry = await db.runTransaction(async (tx) => {
    const e = toEntry(key, (await tx.get(entryRef)).data());
    assertReaderMayReact(e, caller);
    if ((await tx.get(markerRef)).exists) throw new HttpsError('failed-precondition', 'alreadyThanked');
    tx.create(markerRef, {});
    tx.update(entryRef, { thanksCount: FieldValue.increment(1) });
    return e;
  });

  const authorTenant = await tenantOfPerson(entry.authorPersonKey);
  await bestEffort('thankUhuEntry', 'push', () => pushToPersons([entry.authorPersonKey], {
    source: 'uhu',
    type: 'uhu',
    tenantId: authorTenant,
    title: 'Danke für deinen Beitrag',
    body: entryThanksMessage(entry.title, note),
    url: uhuLibraryEntryPath(key),
    channelId: `uhu-entry-${key}`,
  }, 'thankUhuEntry'));
  return { ok: true };
}

export async function handleRateUhuEntry(request: CallableRequest<Record<string, unknown>>): Promise<{ ok: boolean }> {
  const uid = requireAuthUid(request);
  const caller = await requireUhuCaller(uid);
  checkRateLimit(uid, 'rateUhuEntry', 10);
  const key = readKey(request.data?.['key'], 'key');
  const stars = readStars(request.data?.['stars']);
  const text = readText(request.data?.['text'], 'text', { max: UHU_RATING_TEXT_MAX }).trim();

  const db = getFirestore();
  const entryRef = db.collection(UhuLibraryCollection).doc(key);
  const markerRef = db.collection(UhuRatedCollection).doc(entryRateMarkerId(key, caller.personKey, uhuRatingSecret.value()));
  const queueRef = db.collection(UhuRatingQueueCollection).doc();
  await db.runTransaction(async (tx) => {
    const e = toEntry(key, (await tx.get(entryRef)).data());
    assertReaderMayReact(e, caller);
    if ((await tx.get(markerRef)).exists) throw new HttpsError('failed-precondition', 'alreadyRated');
    tx.create(markerRef, {});
    tx.create(queueRef, {
      entryKey: key,
      stars,
      text,
      topicKey: e.topicKeys?.[0] ?? '',
      month: ratingMonth(getTodayStr(DateFormat.StoreDateTime)),
      queuedAt: getTodayStr(),
    });
  });
  return { ok: true };
}

export async function handleGetUhuEntryState(request: CallableRequest<Record<string, unknown>>): Promise<{ isRated: boolean; isThanked: boolean }> {
  const uid = requireAuthUid(request);
  const caller = await requireUhuCaller(uid);
  checkRateLimit(uid, 'getUhuEntryState', 30);
  const key = readKey(request.data?.['key'], 'key');
  const db = getFirestore();
  toEntry(key, (await db.collection(UhuLibraryCollection).doc(key).get()).data());
  const secret = uhuRatingSecret.value();
  const [rated, thanked] = await Promise.all([
    db.collection(UhuRatedCollection).doc(entryRateMarkerId(key, caller.personKey, secret)).get(),
    db.collection(UhuRatedCollection).doc(entryThanksMarkerId(key, caller.personKey, secret)).get(),
  ]);
  return { isRated: rated.exists, isThanked: thanked.exists };
}

export const thankUhuEntry = onSecureCall('thankUhuEntry',
  { cors: true, region: REGION, enforceAppCheck: true, secrets: [uhuRatingSecret] },
  handleThankUhuEntry,
);

export const rateUhuEntry = onSecureCall('rateUhuEntry',
  { cors: true, region: REGION, enforceAppCheck: true, secrets: [uhuRatingSecret] },
  handleRateUhuEntry,
);

export const getUhuEntryState = onSecureCall('getUhuEntryState',
  { cors: true, region: REGION, enforceAppCheck: true, secrets: [uhuRatingSecret] },
  handleGetUhuEntryState,
);
