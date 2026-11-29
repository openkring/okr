import { ListingModel, MarketplaceBoardModel } from '@okr/shared-models';
import { addDuration, subDuration } from '@okr/shared-util-core';

export type ExpiryAction = 'remind' | 'close';

/** Days before the end date on which the author is reminded (spec 1.183 §13). */
export const EXPIRY_REMINDER_DAYS = 7;

/**
 * The StoreDate on which a listing ends: the earlier of `availableUntil` and `openedAt + maxDurationDays`
 * (spec 1.183 §7 «Auto-close»). '' when neither applies (no `availableUntil`, and `maxDurationDays` 0 or no `openedAt`).
 */
export function getListingEndDate(listing: ListingModel, board: MarketplaceBoardModel): string {
  const candidates: string[] = [];
  if (listing.availableUntil) candidates.push(listing.availableUntil.slice(0, 8));
  const opened = (listing.openedAt ?? '').slice(0, 8);
  if (opened.length === 8 && (board.maxDurationDays ?? 0) > 0) {
    candidates.push(addDuration(opened, { days: board.maxDurationDays }));
  }
  return candidates.sort()[0] ?? '';
}

/**
 * What the nightly expiry job does with a listing today (StoreDate): `close` on or after its end date,
 * `remind` exactly EXPIRY_REMINDER_DAYS before it, else nothing. Only open and reserved listings expire.
 */
export function getExpiryAction(listing: ListingModel, board: MarketplaceBoardModel, today: string): ExpiryAction | undefined {
  if (listing.state !== 'open' && listing.state !== 'reserved') return undefined;
  const end = getListingEndDate(listing, board);
  if (!end) return undefined;
  if (today >= end) return 'close';
  if (today === subDuration(end, { days: EXPIRY_REMINDER_DAYS })) return 'remind';
  return undefined;
}
