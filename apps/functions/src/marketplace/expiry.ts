// apps/functions/src/marketplace/expiry.ts
//
// Spec 1.183 §13: the nightly `marketplaceExpiry` job (NIGHTLY_JOBS slot). Every open or reserved
// listing gets `getExpiryAction` for today (Zurich): `remind` 7 days before its end pushes to the
// author, `close` on or after the end closes it (`closedAt`) and pushes. One failing listing never
// stops the others. Archiving placed listings after 30 days is phase C (`placed` does not exist yet).

import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { ListingCollection, type ListingModel, type MarketplaceBoardModel } from '@okr/shared-models';
import { getExpiryAction } from '@okr/social-marketplace-util';

import { storeDateTimeInZurich } from '../ledger/ledger-balance.util';
import { listingTenantOf, pushListingNotice, readBoard } from './shared';

const CONTEXT = 'marketplaceExpiry';

export const REMIND_TITLE = 'Noch verfügbar? Verlängere es oder schliesse es ab.';
export const CLOSED_TITLE = 'Dein Inserat wurde automatisch abgeschlossen.';

export async function runMarketplaceExpiry(now: Date): Promise<{ reminded: number; closed: number; failed: number }> {
  const db = getFirestore();
  const nowStamp = storeDateTimeInZurich(now);
  const today = nowStamp.slice(0, 8);
  const snap = await db.collection(ListingCollection).where('state', 'in', ['open', 'reserved']).get();

  const boards = new Map<string, Promise<MarketplaceBoardModel | undefined>>();
  const boardOf = (key: string): Promise<MarketplaceBoardModel | undefined> => {
    if (!boards.has(key)) boards.set(key, readBoard(key));
    return boards.get(key) as Promise<MarketplaceBoardModel | undefined>;
  };

  let reminded = 0;
  let closed = 0;
  let failed = 0;
  for (const doc of snap.docs) {
    try {
      const listing = { ...(doc.data() as ListingModel), okey: doc.id };
      if (listing.isArchived) continue;
      const board = await boardOf(listing.boardKey ?? '');
      if (!board) continue;
      const action = getExpiryAction(listing, board, today);
      if (!action) continue;

      const notice = { personKeys: [listing.authorKey], tenantId: listingTenantOf(listing), boardKey: listing.boardKey, listingKey: doc.id, body: listing.title ?? '' };
      if (action === 'close') {
        await doc.ref.update({ state: 'closed', closedAt: nowStamp });
        await pushListingNotice({ ...notice, title: CLOSED_TITLE }, CONTEXT);
        closed += 1;
      } else {
        await pushListingNotice({ ...notice, title: REMIND_TITLE }, CONTEXT);
        reminded += 1;
      }
    } catch (err) {
      failed += 1;
      logger.warn(`${CONTEXT}: listing ${doc.id} failed:`, err);
    }
  }
  logger.info(`${CONTEXT}: ${snap.size} listing(s) checked, ${reminded} reminded, ${closed} closed, ${failed} failed`);
  return { reminded, closed, failed };
}
