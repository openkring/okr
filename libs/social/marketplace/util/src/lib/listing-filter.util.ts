import { ListingDirection, ListingModel, ListingState, OfferKind } from '@okr/shared-models';
import { fill, nameMatches } from '@okr/shared-util-core';

/** The board list's client-side filters (spec 1.183 §11.1). '' = no restriction. */
export interface ListingFilter {
  searchTerm: string;
  direction: ListingDirection | '';
  categoryKey: string;
  offerKind: OfferKind | '';
  onlyFree: boolean;
}

export const DEFAULT_LISTING_FILTER: ListingFilter = {
  searchTerm: '',
  direction: 'offer',
  categoryKey: '',
  offerKind: '',
  onlyFree: false,
};

export function filterListings(listings: ListingModel[], filter: ListingFilter): ListingModel[] {
  return listings.filter((l) =>
    (!filter.direction || (l.direction ?? 'offer') === filter.direction)
    && (!filter.categoryKey || l.categoryKey === filter.categoryKey)
    && (!filter.offerKind || l.offerKind === filter.offerKind)
    && (!filter.onlyFree || l.priceKind === 'free')
    && nameMatches(`${l.index ?? ''} ${l.description ?? ''}`, filter.searchTerm)
  );
}

/** Number of listings per category key (for the category chips); listings without a category are not counted. */
export function countByCategory(listings: ListingModel[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const l of listings) {
    if (l.categoryKey) counts[l.categoryKey] = (counts[l.categoryKey] ?? 0) + 1;
  }
  return counts;
}

const STATE_ORDER: ListingState[] = ['draft', 'submitted', 'open', 'reserved', 'placed', 'closed'];

/** «Meine Inserate»: the listings grouped by state in lifecycle order; empty states are left out. */
export function groupListingsByState(listings: ListingModel[]): { state: ListingState; listings: ListingModel[] }[] {
  return STATE_ORDER
    .map((state) => ({ state, listings: listings.filter((l) => l.state === state) }))
    .filter((group) => group.listings.length > 0);
}

/** The in-app route of a listing's detail page. */
export function getListingPath(boardKey: string, listingKey: string): string {
  return `/private/marketplace/${boardKey}/${listingKey}`;
}

/** The pre-filled first DM message; the template carries `{title}` and `{link}` (single braces, see `fill`). */
export function getListingDmDraft(template: string, title: string, link: string): string {
  return fill(template, { title, link });
}
