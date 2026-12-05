import { describe, expect, it } from 'vitest';

import { subscriptionFormOf, subscriptionKey } from './subscription.util';

describe('subscriptionKey', () => {
  it('is one fixed id per board and person, so a member never holds two subscriptions', () => {
    expect(subscriptionKey('bOpen', 'pMember')).toBe('bOpen_pMember');
  });
});

describe('subscriptionFormOf', () => {
  it('starts inactive with every direction of the board', () => {
    expect(subscriptionFormOf(undefined, ['offer', 'request'], [])).toEqual({ active: false, directions: ['offer', 'request'], categoryKeys: [] });
  });
  it('keeps the stored choice that the board still offers', () => {
    expect(subscriptionFormOf({ directions: ['request'], categoryKeys: ['skiff'] }, ['offer', 'request'], ['skiff', 'ruder']))
      .toEqual({ active: true, directions: ['request'], categoryKeys: ['skiff'] });
  });
  it('falls back to the board directions when none of the stored ones is left (review finding I1)', () => {
    expect(subscriptionFormOf({ directions: ['request'], categoryKeys: [] }, ['offer'], [])).toEqual({ active: true, directions: ['offer'], categoryKeys: [] });
  });
  it('drops categories the board no longer has', () => {
    expect(subscriptionFormOf({ directions: ['offer'], categoryKeys: ['gone', 'skiff'] }, ['offer'], ['skiff']).categoryKeys).toEqual(['skiff']);
  });
  it('copes with a stored subscription that lacks its arrays', () => {
    expect(subscriptionFormOf({} as never, ['offer'], [])).toEqual({ active: true, directions: ['offer'], categoryKeys: [] });
  });
});
