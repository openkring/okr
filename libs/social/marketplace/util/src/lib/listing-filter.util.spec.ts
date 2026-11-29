import { describe, expect, it } from 'vitest';

import { ListingModel } from '@okr/shared-models';

import { countByCategory, DEFAULT_LISTING_FILTER, filterListings, getListingDmDraft, getListingPath, groupListingsByState } from './listing-filter.util';

function listing(patch: Partial<ListingModel>): ListingModel {
  return Object.assign(new ListingModel('scs'), patch);
}

const skiff = listing({ okey: 'a', title: 'Skiff Empacher', index: 't:Skiff Empacher c:boote', categoryKey: 'boote', offerKind: 'sell', priceKind: 'negotiable', price: 240000, state: 'open' });
const oars = listing({ okey: 'b', title: 'Skull-Paar', index: 't:Skull-Paar c:ruder', categoryKey: 'ruder', offerKind: 'giveAway', priceKind: 'free', state: 'reserved', description: 'Concept2 Big Blade' });
const wanted = listing({ okey: 'c', title: 'Suche Ergometer', index: 't:Suche Ergometer', direction: 'request', state: 'open' });
const all = [skiff, oars, wanted];

describe('filterListings', () => {
  it('keeps the offers only by default', () => {
    expect(filterListings(all, DEFAULT_LISTING_FILTER).map((l) => l.okey)).toEqual(['a', 'b']);
  });

  it('shows the requests when the direction is request', () => {
    expect(filterListings(all, { ...DEFAULT_LISTING_FILTER, direction: 'request' }).map((l) => l.okey)).toEqual(['c']);
  });

  it('ignores the direction when it is empty', () => {
    expect(filterListings(all, { ...DEFAULT_LISTING_FILTER, direction: '' })).toHaveLength(3);
  });

  it('filters by category, offer kind and «nur gratis»', () => {
    expect(filterListings(all, { ...DEFAULT_LISTING_FILTER, categoryKey: 'ruder' }).map((l) => l.okey)).toEqual(['b']);
    expect(filterListings(all, { ...DEFAULT_LISTING_FILTER, offerKind: 'sell' }).map((l) => l.okey)).toEqual(['a']);
    expect(filterListings(all, { ...DEFAULT_LISTING_FILTER, onlyFree: true }).map((l) => l.okey)).toEqual(['b']);
  });

  it('searches the index and the description', () => {
    expect(filterListings(all, { ...DEFAULT_LISTING_FILTER, searchTerm: 'empacher' }).map((l) => l.okey)).toEqual(['a']);
    expect(filterListings(all, { ...DEFAULT_LISTING_FILTER, searchTerm: 'concept2' }).map((l) => l.okey)).toEqual(['b']);
  });
});

describe('countByCategory', () => {
  it('counts the listings per category and skips listings without one', () => {
    expect(countByCategory([skiff, oars, wanted, listing({ categoryKey: 'boote' })])).toEqual({ boote: 2, ruder: 1 });
  });
});

describe('groupListingsByState', () => {
  it('groups in lifecycle order and leaves out empty states', () => {
    const draft = listing({ okey: 'd', state: 'draft' });
    const closed = listing({ okey: 'e', state: 'closed' });
    const groups = groupListingsByState([closed, skiff, draft, oars, wanted]);
    expect(groups.map((g) => g.state)).toEqual(['draft', 'open', 'reserved', 'closed']);
    expect(groups[1].listings.map((l) => l.okey)).toEqual(['a', 'c']);
  });
});

describe('getListingPath / getListingDmDraft', () => {
  it('builds the in-app path of the detail page', () => {
    expect(getListingPath('board1', 'a')).toBe('/private/marketplace/board1/a');
  });

  it('fills the DM draft template', () => {
    expect(getListingDmDraft('Zu deinem Inserat «{title}»: {link}', 'Skiff', 'https://x/y')).toBe('Zu deinem Inserat «Skiff»: https://x/y');
  });
});
