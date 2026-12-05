import { describe, expect, it } from 'vitest';

import { subscriptionValidations } from './subscription.validations';

describe('subscriptionValidations', () => {
  it('needs offers or requests while the notice is on', () => {
    expect(subscriptionValidations({ active: true, directions: [], categoryKeys: [] }).getErrors('directions')).not.toEqual([]);
  });
  it('accepts an empty choice when the notice is off', () => {
    expect(subscriptionValidations({ active: false, directions: [], categoryKeys: [] }).isValid()).toBe(true);
  });
  it('accepts offers in all categories', () => {
    expect(subscriptionValidations({ active: true, directions: ['offer'], categoryKeys: [] }).isValid()).toBe(true);
  });
});
