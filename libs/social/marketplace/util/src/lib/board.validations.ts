import { enforce, staticSuite, test, only } from 'vest';

import { MarketplaceBoardModel } from '@okr/shared-models';

import { PFX } from './marketplace-i18n';

const V = PFX + 'validation.';

export const boardValidations = staticSuite((model: MarketplaceBoardModel, field?: string) => {
  only(field);
  test('name', V + 'nameRequired', () => {
    enforce((model.name ?? '').trim()).isNotEmpty();
  });
  test('maxImages', V + 'maxImages', () => {
    enforce(model.maxImages).greaterThanOrEquals(0).lessThanOrEquals(20);
  });
  test('maxDurationDays', V + 'maxDuration', () => {
    enforce(model.maxDurationDays).greaterThanOrEquals(0);
  });
  test('directions', V + 'directionsRequired', () => {
    enforce((model.directions ?? ['offer']).length).greaterThan(0);
  });
});
