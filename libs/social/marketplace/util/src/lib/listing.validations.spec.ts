import { describe, expect, it } from 'vitest';

import { ListingModel, MarketplaceBoardModel } from '@okr/shared-models';

import { LISTING_DESCRIPTION_MAX, LISTING_TITLE_MAX, listingValidations } from './listing.validations';

const board = new MarketplaceBoardModel('scs');
board.maxImages = 10;
const valid = () =>
  Object.assign(new ListingModel('scs'), { title: 'Gratis Boot', offerKind: 'giveAway', priceKind: 'free', price: 0 }) as ListingModel;
const errorsOf = (l: ListingModel, field: string) => listingValidations(l, board).getErrors(field);

describe('listingValidations', () => {
  it('accepts a valid giveAway', () => {
    expect(listingValidations(valid(), board).isValid()).toBe(true);
  });
  it('title too short / too long', () => {
    expect(errorsOf({ ...valid(), title: 'ab' }, 'title')).not.toEqual([]);
    expect(errorsOf({ ...valid(), title: 'x'.repeat(LISTING_TITLE_MAX + 1) }, 'title')).not.toEqual([]);
    expect(errorsOf({ ...valid(), title: 'x'.repeat(LISTING_TITLE_MAX) }, 'title')).toEqual([]);
  });
  it('description too long', () => {
    expect(errorsOf({ ...valid(), description: 'x'.repeat(LISTING_DESCRIPTION_MAX + 1) }, 'description')).not.toEqual([]);
  });
  it('negotiable needs a price', () => {
    expect(errorsOf({ ...valid(), priceKind: 'negotiable', price: 0 }, 'price')).not.toEqual([]);
    expect(errorsOf({ ...valid(), priceKind: 'negotiable', price: 100 }, 'price')).toEqual([]);
  });
  it('availableUntil before availableFrom', () => {
    expect(errorsOf({ ...valid(), availableFrom: '20270301', availableUntil: '20270201' }, 'availableUntil')).not.toEqual([]);
  });
  it('too many images', () => {
    expect(errorsOf({ ...valid(), imageKeys: Array.from({ length: 11 }, (_, i) => 'i' + i) }, 'imageKeys')).not.toEqual([]);
  });
  it('rejects non-https links', () => {
    expect(errorsOf({ ...valid(), links: ['http://x.ch'] }, 'links')).not.toEqual([]);
    expect(errorsOf({ ...valid(), links: ['https://x.ch'] }, 'links')).toEqual([]);
  });
});
