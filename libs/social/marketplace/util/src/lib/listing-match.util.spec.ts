import { describe, expect, it } from 'vitest';

import { isNewlyOpened, newListingRecipients, requestMatchesOffer, subscriptionMatches } from './listing-match.util';

describe('isNewlyOpened', () => {
  it('is true when a listing opens for the first time (publish or approve)', () => {
    expect(isNewlyOpened(undefined, { state: 'open' })).toBe(true);
    expect(isNewlyOpened({ state: 'draft' }, { state: 'open' })).toBe(true);
    expect(isNewlyOpened({ state: 'submitted' }, { state: 'open' })).toBe(true);
  });
  it('is false on a reopen, an edit or an archived listing', () => {
    expect(isNewlyOpened({ state: 'closed' }, { state: 'open' })).toBe(false);
    expect(isNewlyOpened({ state: 'reserved' }, { state: 'open' })).toBe(false);
    expect(isNewlyOpened({ state: 'open' }, { state: 'open' })).toBe(false);
    expect(isNewlyOpened({ state: 'draft' }, { state: 'open', isArchived: true })).toBe(false);
    expect(isNewlyOpened({ state: 'open' }, undefined)).toBe(false);
  });
});

describe('requestMatchesOffer', () => {
  it('matches the same category, or any offer when one side has none (owner decision B2)', () => {
    expect(requestMatchesOffer({ categoryKey: 'skiff' }, { categoryKey: 'skiff' })).toBe(true);
    expect(requestMatchesOffer({ categoryKey: 'skiff' }, { categoryKey: 'ruder' })).toBe(false);
    expect(requestMatchesOffer({ categoryKey: '' }, { categoryKey: 'ruder' })).toBe(true);
    expect(requestMatchesOffer({ categoryKey: 'skiff' }, { categoryKey: '' })).toBe(true);
  });
});

describe('subscriptionMatches', () => {
  it('matches by direction and category; [] means all categories', () => {
    expect(subscriptionMatches({ isArchived: false, directions: ['offer'], categoryKeys: [] }, { direction: 'offer', categoryKey: '' })).toBe(true);
    expect(subscriptionMatches({ isArchived: false, directions: ['request'], categoryKeys: [] }, { direction: 'offer', categoryKey: '' })).toBe(false);
    expect(subscriptionMatches({ isArchived: false, directions: ['offer'], categoryKeys: ['skiff'] }, { direction: 'offer', categoryKey: 'skiff' })).toBe(true);
    expect(subscriptionMatches({ isArchived: false, directions: ['offer'], categoryKeys: ['skiff'] }, { direction: 'offer', categoryKey: 'ruder' })).toBe(false);
  });
  it('sends a listing without a category only to whole-board subscribers', () => {
    expect(subscriptionMatches({ isArchived: false, directions: ['offer'], categoryKeys: ['skiff'] }, { direction: 'offer', categoryKey: '' })).toBe(false);
  });
  it('ignores an archived subscription', () => {
    expect(subscriptionMatches({ isArchived: true, directions: ['offer'], categoryKeys: [] }, { direction: 'offer', categoryKey: '' })).toBe(false);
  });
});

describe('newListingRecipients', () => {
  it('never tells the author, drops duplicates and sends a match only once', () => {
    expect(newListingRecipients('A', ['B', 'A', 'B', ''], ['B', 'C', 'A', 'C'])).toEqual({ match: ['B'], subscribers: ['C'] });
  });
});
