import { enforce, staticSuite, test, only } from 'vest';

import { ListingModel, MarketplaceBoardModel } from '@okr/shared-models';

import { PFX } from './marketplace-i18n';

export const LISTING_TITLE_MIN = 3;
export const LISTING_TITLE_MAX = 80;
export const LISTING_DESCRIPTION_MAX = 4000;

const V = PFX + 'validation.';

export const listingValidations = staticSuite((model: ListingModel, board: MarketplaceBoardModel, field?: string) => {
  only(field);
  test('title', V + 'titleTooShort', () => {
    enforce((model.title ?? '').trim().length).greaterThanOrEquals(LISTING_TITLE_MIN);
  });
  test('title', V + 'titleTooLong', () => {
    enforce((model.title ?? '').length).lessThanOrEquals(LISTING_TITLE_MAX);
  });
  test('description', V + 'descriptionTooLong', () => {
    enforce((model.description ?? '').length).lessThanOrEquals(LISTING_DESCRIPTION_MAX);
  });
  test('price', V + 'priceRequired', () => {
    if (model.priceKind === 'negotiable' || model.priceKind === 'fixed') enforce(model.price).greaterThan(0);
  });
  test('availableUntil', V + 'untilBeforeFrom', () => {
    if (model.availableFrom && model.availableUntil) enforce(model.availableUntil >= model.availableFrom).isTruthy();
  });
  test('imageKeys', V + 'tooManyImages', () => {
    enforce((model.imageKeys ?? []).length).lessThanOrEquals(board.maxImages);
  });
  test('links', V + 'linkNotHttps', () => {
    enforce((model.links ?? []).every(l => /^https:\/\/\S+$/i.test(l))).isTruthy();
  });
});
