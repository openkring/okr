import { describe, expect, it } from 'vitest';

import { ListingModel, ListingState, MarketplaceBoardModel } from '@okr/shared-models';

import { getExpiryAction, getListingEndDate } from './listing-expiry.util';

const board = (maxDurationDays = 90) => {
  const b = new MarketplaceBoardModel('scs');
  b.maxDurationDays = maxDurationDays;
  return b;
};
const listing = (extra: Partial<ListingModel> = {}, state: ListingState = 'open') => {
  const l = new ListingModel('scs');
  l.state = state;
  return Object.assign(l, extra);
};

describe('getExpiryAction', () => {
  it('closes on the availableUntil date', () => {
    expect(getExpiryAction(listing({ availableUntil: '20261210' }), board(0), '20261210')).toBe('close');
  });
  it('closes after the availableUntil date (a missed run)', () => {
    expect(getExpiryAction(listing({ availableUntil: '20261210' }), board(0), '20261212')).toBe('close');
  });
  it('reminds 7 days before availableUntil', () => {
    expect(getExpiryAction(listing({ availableUntil: '20261210' }), board(0), '20261203')).toBe('remind');
  });
  it('does nothing 6 days before availableUntil', () => {
    expect(getExpiryAction(listing({ availableUntil: '20261210' }), board(0), '20261204')).toBeUndefined();
  });
  it('does nothing without an end: maxDurationDays 0 and no availableUntil', () => {
    expect(getExpiryAction(listing({ openedAt: '20260901120000' }), board(0), '20991231')).toBeUndefined();
  });
  it('closes after maxDurationDays since openedAt', () => {
    expect(getExpiryAction(listing({ openedAt: '20260901120000' }), board(90), '20261130')).toBe('close');
  });
  it('reminds 7 days before the maxDurationDays end', () => {
    expect(getExpiryAction(listing({ openedAt: '20260901120000' }), board(90), '20261123')).toBe('remind');
  });
  it('takes the earlier of availableUntil and openedAt + maxDurationDays', () => {
    const l = listing({ openedAt: '20260901120000', availableUntil: '20261001' });
    expect(getExpiryAction(l, board(90), '20261001')).toBe('close');
    expect(getExpiryAction(listing({ openedAt: '20260901120000', availableUntil: '20270101' }), board(90), '20261130')).toBe('close');
  });
  it('applies to reserved listings too', () => {
    expect(getExpiryAction(listing({ availableUntil: '20261210' }, 'reserved'), board(0), '20261210')).toBe('close');
  });
  it('ignores closed, draft and submitted listings', () => {
    for (const state of ['closed', 'draft', 'submitted', 'placed'] as ListingState[]) {
      expect(getExpiryAction(listing({ availableUntil: '20261210' }, state), board(0), '20261210')).toBeUndefined();
    }
  });
});

describe('getListingEndDate', () => {
  it('is empty when neither an end date nor a duration applies', () => {
    expect(getListingEndDate(listing(), board(90))).toBe('');
    expect(getListingEndDate(listing({ openedAt: '20260901120000' }), board(0))).toBe('');
  });
});
