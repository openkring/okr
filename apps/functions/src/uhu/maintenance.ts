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
// A failing request or helper never stops the others.

import { logger } from 'firebase-functions/v2';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

import {
  UhuHelperCollection, UhuRatingCollection, UhuRatingQueueCollection, UhuRatingModel, UhuRequestCollection, type UhuRequestModel,
} from '@okr/shared-models';
import { getMaintenanceAction, selectRatingsToPublish, uhuRatingScope } from '@okr/social-uhu-util';

import { storeDateTimeInZurich } from '../ledger/ledger-balance.util';
import { pushToPersons } from '../srv/push';
import { helperTenantOf, toRequest, uhuRequestPath } from './shared';

const CONTEXT = 'uhuMaintenance';

/** Queue items published per helper and night; a longer queue continues the next night. */
export const UHU_RATING_BATCH_MAX = 150;

/** A pending rating (functions-only `uhu-rating-queue`, written by rateUhuHelp). `tenants` is the scope it was rated in. */
interface QueueItem { helperKey: string; tenants?: string[]; stars: number; text: string; month: string; topicKey: string; queuedAt: string }

export async function runUhuMaintenance(now: Date): Promise<{ reminded: number; expired: number; closed: number; published: number; discarded: number; failed: number }> {
  const db = getFirestore();
  const nowStamp = storeDateTimeInZurich(now);
  const today = nowStamp.slice(0, 8);
  const result = { reminded: 0, expired: 0, closed: 0, published: 0, discarded: 0, failed: 0 };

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
  const items = queue.docs.map((d) => ({ ref: d.ref, ...(d.data() as unknown as QueueItem) }));
  const due = new Set(selectRatingsToPublish(items, today));
  const byHelper = new Map<string, typeof items>();
  for (const item of items) byHelper.set(item.helperKey, [...(byHelper.get(item.helperKey) ?? []), item]);

  for (const [helperKey, entries] of byHelper) {
    try {
      const helperRef = db.collection(UhuHelperCollection).doc(helperKey);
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
        const rating = Object.assign(new UhuRatingModel(), { helperKey, tenants, stars: e.stars, text: e.text, month: e.month, topicKey: e.topicKey }) as unknown as Record<string, unknown>;
        delete rating['okey'];
        batch.set(db.collection(UhuRatingCollection).doc(), rating);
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
  logger.info(`${CONTEXT}: ${JSON.stringify(result)}`);
  return result;
}
