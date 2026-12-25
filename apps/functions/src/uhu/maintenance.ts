// apps/functions/src/uhu/maintenance.ts
//
// runUhuMaintenance (spec 1.188 §7, §9): the nightly `uhuMaintenance` job.
//   1. Open requests: only `state == 'requested'` and `state == 'done'` are scanned (never the terminal states).
//      getMaintenanceAction decides: `remindExpiry` pushes the helper (it fires on exactly one day, so once),
//      `expire` sets `expired`, `close` sets `closed`. The contact is NOT deleted here: onUhuRequestWritten
//      deletes it on the transition (ruling R3).
//   2. Rating queue: selectRatingsToPublish picks the helpers whose queue is due (2+ ratings or one waited 14
//      days). Per such helper ONE batch writes every rating to `uhu-ratings` (random id, no request, no
//      requester, no time), increments ratingCount/ratingSum once and deletes the queue items, so a crash
//      cannot publish twice. Items of an archived or missing helper are deleted without publishing.
//      The rating's tenants come from the HELPER doc (immutable level and tenants): `['uhu']` for a 1LS helper,
//      the club for a 2LS one, so a 2LS rating never reaches the shared scope (§13), whatever the queue item's
//      own `tenants` say.
//   3. Library entry ratings (phase B): queue items with an `entryKey` are grouped per entry (selectRatingsToPublish
//      groups by `entryKey || helperKey`). A due entry publishes the same way — one batch writes every rating as
//      UhuRatingModel { tenants ['uhu'], helperKey '', entryKey, month, … }, moves the ENTRY's ratingCount /
//      ratingSum and deletes the items. The queue of a missing, archived or hidden entry is deleted unpublished;
//      a withdrawn (draft) entry keeps its queue until it is published again.
//   4. Orphan videos (phase B, §10): reapUhuOrphanVideos lists `uhu/library/` in the private bucket and deletes an
//      object older than 48 h whose entry is missing, archived or names another path — an upload never saved, or a
//      file the trigger could not delete. A fresh upload (the author may still be editing) is never touched.
// A failing request, helper, entry or file never stops the others.

import { logger } from 'firebase-functions/v2';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

import {
  UhuHelperCollection, UhuLibraryCollection, UhuRatingCollection, UhuRatingQueueCollection, UhuRatingModel, UhuRequestCollection, type UhuRequestModel,
} from '@okr/shared-models';
import { getMaintenanceAction, selectRatingsToPublish, uhuRatingScope } from '@okr/social-uhu-util';

import { privateBucket } from '../_storage/private-bucket';
import { storeDateTimeInZurich } from '../ledger/ledger-balance.util';
import { pushToPersons } from '../srv/push';
import { helperTenantOf, toRequest, uhuRequestPath } from './shared';

const CONTEXT = 'uhuMaintenance';

/** Queue items published per helper and night; a longer queue continues the next night. */
export const UHU_RATING_BATCH_MAX = 150;

/**
 * A pending rating (functions-only `uhu-rating-queue`): of a helper (rateUhuHelp, `helperKey`; `tenants` is the scope
 * it was rated in) or of a library entry (rateUhuEntry, `entryKey`, no helperKey).
 */
interface QueueItem { helperKey?: string; entryKey?: string; tenants?: string[]; stars: number; text: string; month: string; topicKey: string; queuedAt: string }
type QueueEntry = QueueItem & { ref: FirebaseFirestore.DocumentReference };

function toRatingData(e: QueueItem, fields: { helperKey: string; entryKey: string; tenants: string[] }): Record<string, unknown> {
  const rating = Object.assign(new UhuRatingModel(), { ...fields, stars: e.stars, text: e.text, month: e.month, topicKey: e.topicKey }) as unknown as Record<string, unknown>;
  delete rating['okey'];
  return rating;
}

/** An uploaded library video no entry references is reaped after 48 h. */
export const UHU_ORPHAN_VIDEO_MAX_AGE_MS = 48 * 3600 * 1000;

const UHU_VIDEO_PREFIX = 'uhu/library/';
const ENTRY_OF_VIDEO = /^uhu\/library\/([A-Za-z0-9_-]{1,128})\/[^/]+$/;

/**
 * Deletes the uploaded library videos no live entry references: older than 48 h, and the entry (the folder name) is
 * missing, archived or names another `videoDocumentKey`. Objects whose name does not fit `uhu/library/<key>/<file>`
 * are left alone. Returns the number of deleted objects; one failing file never stops the sweep.
 */
export async function reapUhuOrphanVideos(now: Date): Promise<number> {
  const [files] = await privateBucket().getFiles({ prefix: UHU_VIDEO_PREFIX });
  const db = getFirestore();
  const entries = new Map<string, Record<string, unknown> | undefined>();
  let reaped = 0;
  for (const file of files) {
    try {
      const created = new Date(String(file.metadata?.timeCreated ?? '')).getTime();
      if (!Number.isFinite(created) || created <= 0 || now.getTime() - created <= UHU_ORPHAN_VIDEO_MAX_AGE_MS) continue;
      const entryKey = ENTRY_OF_VIDEO.exec(file.name)?.[1];
      if (!entryKey) continue;
      if (!entries.has(entryKey)) entries.set(entryKey, (await db.collection(UhuLibraryCollection).doc(entryKey).get()).data());
      const entry = entries.get(entryKey);
      if (entry && entry['isArchived'] !== true && entry['videoDocumentKey'] === file.name) continue;
      await file.delete({ ignoreNotFound: true });
      reaped += 1;
    } catch (err) {
      logger.warn(`${CONTEXT}: could not reap the video "${file.name}":`, err);
    }
  }
  return reaped;
}

export async function runUhuMaintenance(now: Date): Promise<{ reminded: number; expired: number; closed: number; published: number; discarded: number; reaped: number; failed: number }> {
  const db = getFirestore();
  const nowStamp = storeDateTimeInZurich(now);
  const today = nowStamp.slice(0, 8);
  const result = { reminded: 0, expired: 0, closed: 0, published: 0, discarded: 0, reaped: 0, failed: 0 };

  for (const state of ['requested', 'done']) {
    const snap = await db.collection(UhuRequestCollection).where('state', '==', state).get();
    for (const doc of snap.docs) {
      try {
        const request: UhuRequestModel = toRequest(doc.id, doc.data());
        const action = getMaintenanceAction(request, today);
        if (action === 'expire') {
          await doc.ref.update({ state: 'expired' });
          result.expired += 1;
        } else if (action === 'close') {
          await doc.ref.update({ state: 'closed' });
          result.closed += 1;
        } else if (action === 'remindExpiry') {
          await pushToPersons([request.helperPersonKey], {
            source: 'uhu',
            type: 'uhu',
            tenantId: await helperTenantOf(request),
            title: 'Anfrage läuft bald ab',
            body: `Die Anfrage «${request.title}» wartet noch auf deine Antwort.`,
            url: uhuRequestPath(doc.id),
            channelId: `uhu-${doc.id}`,
          }, CONTEXT);
          result.reminded += 1;
        }
      } catch (err) {
        result.failed += 1;
        logger.warn(`${CONTEXT}: request ${doc.id} failed:`, err);
      }
    }
  }

  const queue = await db.collection(UhuRatingQueueCollection).get();
  const items: QueueEntry[] = queue.docs.map((d) => ({ ref: d.ref, ...(d.data() as unknown as QueueItem) }));
  const due = new Set(selectRatingsToPublish(items.map((i) => ({ ...i, helperKey: i.helperKey ?? '' })), today));
  const byHelper = new Map<string, QueueEntry[]>();
  const byEntry = new Map<string, QueueEntry[]>();
  for (const item of items) {
    if (item.entryKey) byEntry.set(item.entryKey, [...(byEntry.get(item.entryKey) ?? []), item]);
    else byHelper.set(item.helperKey ?? '', [...(byHelper.get(item.helperKey ?? '') ?? []), item]);
  }

  for (const [helperKey, entries] of byHelper) {
    try {
      const helperRef = db.collection(UhuHelperCollection).doc(helperKey || '-');
      const helper = helperKey ? (await helperRef.get()).data() : undefined;
      const batch = db.batch();
      if (!helper || helper['isArchived'] === true) {
        entries.forEach((e) => batch.delete(e.ref));
        await batch.commit();
        result.discarded += entries.length;
        continue;
      }
      if (!due.has(helperKey)) continue;
      const level = helper['level'] === '2ls' ? '2ls' : '1ls';
      const helperTenants = Array.isArray(helper['tenants']) ? (helper['tenants'] as string[]) : [];
      const tenants = uhuRatingScope(level, helperTenants[0] ?? '');
      const slice = entries.slice(0, UHU_RATING_BATCH_MAX);
      for (const e of slice) {
        batch.set(db.collection(UhuRatingCollection).doc(), toRatingData(e, { helperKey, entryKey: '', tenants }));
        batch.delete(e.ref);
      }
      batch.update(helperRef, {
        ratingCount: FieldValue.increment(slice.length),
        ratingSum: FieldValue.increment(slice.reduce((sum, e) => sum + e.stars, 0)),
      });
      await batch.commit();
      result.published += slice.length;
    } catch (err) {
      result.failed += 1;
      logger.warn(`${CONTEXT}: rating queue of a helper failed:`, err);
    }
  }

  for (const [entryKey, entries] of byEntry) {
    try {
      const entryRef = db.collection(UhuLibraryCollection).doc(entryKey.includes('/') ? '-' : entryKey);
      const entry = entryKey.includes('/') ? undefined : (await entryRef.get()).data();
      const batch = db.batch();
      if (!entry || entry['isArchived'] === true || entry['state'] === 'hidden') {
        entries.forEach((e) => batch.delete(e.ref));
        await batch.commit();
        result.discarded += entries.length;
        continue;
      }
      if (entry['state'] !== 'published' || !due.has(entryKey)) continue;
      const slice = entries.slice(0, UHU_RATING_BATCH_MAX);
      for (const e of slice) {
        batch.set(db.collection(UhuRatingCollection).doc(), toRatingData(e, { helperKey: '', entryKey, tenants: ['uhu'] }));
        batch.delete(e.ref);
      }
      batch.update(entryRef, {
        ratingCount: FieldValue.increment(slice.length),
        ratingSum: FieldValue.increment(slice.reduce((sum, e) => sum + e.stars, 0)),
      });
      await batch.commit();
      result.published += slice.length;
    } catch (err) {
      result.failed += 1;
      logger.warn(`${CONTEXT}: rating queue of a library entry failed:`, err);
    }
  }

  try {
    result.reaped = await reapUhuOrphanVideos(now);
  } catch (err) {
    result.failed += 1;
    logger.warn(`${CONTEXT}: orphan video sweep failed:`, err);
  }
  logger.info(`${CONTEXT}: ${JSON.stringify(result)}`);
  return result;
}
