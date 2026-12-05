import { enforce, omitWhen, staticSuite, test } from 'vest';

import { ListingDirection } from '@okr/shared-models';

import { PFX } from './marketplace-i18n';

/** What the «Neue Inserate melden» form edits; `active: false` removes the subscription (spec 1.183 phase B). */
export interface SubscriptionFormModel {
  active: boolean;
  directions: ListingDirection[];
  categoryKeys: string[];
}

const V = PFX + 'validation.';

export const subscriptionValidations = staticSuite((model: SubscriptionFormModel) => {
  omitWhen(model.active !== true, () => {
    test('directions', V + 'directionsRequired', () => {
      enforce((model.directions ?? []).length).greaterThan(0);
    });
  });
});
