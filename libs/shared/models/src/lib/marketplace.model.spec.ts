import { describe, expect, it } from 'vitest';

import { ResourceModel } from './resource.model';

import {
  InquiryCollection,
  InquiryModel,
  InquiryModelName, MarketplaceSubscriptionCollection, MarketplaceSubscriptionModel, MarketplaceSubscriptionModelName,
  ListingCollection,
  ListingModel,
  ListingModelName,
  ListingPlacementPath,
  MarketplaceBoardCollection,
  MarketplaceBoardModel,
  MarketplaceBoardModelName,
  MarketplaceItemType,
  isMarketplaceItem, withoutMarketplaceItems,
} from './marketplace.model';

describe('ListingModel', () => {
  it('is scoped to the given tenant and starts as a free draft', () => {
    const listing = new ListingModel('scs');
    expect(listing.tenants).toEqual(['scs']);
    expect(listing.state).toBe('draft');
    expect(listing.priceKind).toBe('free');
    expect(listing.price).toBe(0);
    expect(listing.currency).toBe('CHF');
    expect(listing.quantity).toBe(1);
    expect(listing.imageKeys).toEqual([]);
    expect(listing.links).toEqual([]);
    expect(listing.commentCount).toBe(0);
  });
});

describe('MarketplaceBoardModel', () => {
  it('is scoped to the given tenant with conservative defaults', () => {
    const board = new MarketplaceBoardModel('scs');
    expect(board.tenants).toEqual(['scs']);
    expect(board.directions).toEqual(['offer']);
    expect(board.offerKinds).toEqual(['sell', 'giveAway']);
    expect(board.handovers).toEqual(['pickup']);
    expect(board.visibility).toBe('members');
    expect(board.postingRole).toBe('registered');
    expect(board.contactMode).toBe('direct');
    expect(board.allowEmailContact).toBe(true);
    expect(board.maxDurationDays).toBe(90);
    expect(board.maxImages).toBe(10);
    expect(board.fees).toBeUndefined();
  });
});

describe('InquiryModel', () => {
  it('is scoped to the given tenant and starts new, by e-mail', () => {
    const inquiry = new InquiryModel('scs');
    expect(inquiry.tenants).toEqual(['scs']);
    expect(inquiry.channel).toBe('email');
    expect(inquiry.state).toBe('new');
  });
});

describe('marketplace constants', () => {
  it('names the collections and the placement sub-document', () => {
    expect(MarketplaceBoardCollection).toBe('marketplace-boards');
    expect(MarketplaceBoardModelName).toBe('marketplaceBoard');
    expect(ListingCollection).toBe('marketplace-listings');
    expect(ListingModelName).toBe('listing');
    expect(InquiryCollection).toBe('marketplace-inquiries');
    expect(InquiryModelName).toBe('inquiry');
    expect(ListingPlacementPath).toBe('private/placement');
    expect(MarketplaceSubscriptionCollection).toBe('marketplace-subscriptions');
    expect(MarketplaceSubscriptionModelName).toBe('marketplaceSubscription');
  });
  it('subscribes to offers in all categories by default, in the given tenant', () => {
    const sub = new MarketplaceSubscriptionModel('scs');
    expect(sub.tenants).toEqual(['scs']);
    expect(sub.directions).toEqual(['offer']);
    expect(sub.categoryKeys).toEqual([]);
  });
});

describe('listing item (D11)', () => {
  it('has no item until one is created', () => {
    expect(new ListingModel('scs').resourceKey).toBe('');
    expect('properties' in new ListingModel('scs')).toBe(false);
  });
  it('recognises a marketplace item by its type', () => {
    expect(MarketplaceItemType).toBe('marketplace');
    expect(isMarketplaceItem({ type: 'marketplace' })).toBe(true);
    expect(isMarketplaceItem({ type: 'rboat' })).toBe(false);
    expect(isMarketplaceItem(undefined)).toBe(false);
  });
});

describe('withoutMarketplaceItems', () => {
  it('drops exactly the marketplace items, keeping the order', () => {
    const r = (okey: string, type: string) => Object.assign(new ResourceModel('scs'), { okey, type });
    const list = [r('a', 'rboat'), r('L1', 'marketplace'), r('b', 'key'), r('L2', 'marketplace'), r('c', 'locker')];
    expect(withoutMarketplaceItems(list).map((x) => x.okey)).toEqual(['a', 'b', 'c']);
  });
});
