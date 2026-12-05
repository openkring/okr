import { describe, expect, it } from 'vitest';

import { SHORT_NAME_LENGTH } from '@okr/shared-constants';
import { ListingModel } from '@okr/shared-models';

import { newMarketplaceItem } from './item.util';
import { ITEM_DIMENSION_MAX_CM, ITEM_WEIGHT_MAX_KG, itemValidations } from './item.validations';

const item = (p: object) => Object.assign(newMarketplaceItem(Object.assign(new ListingModel('scs'), { okey: 'L1', title: 'Skiff' })), p);

describe('itemValidations', () => {
  it('passes a default item', () => {
    expect(itemValidations(item({})).isValid()).toBe(true);
  });
  it('rejects a negative weight and an oversized length', () => {
    expect(ITEM_DIMENSION_MAX_CM).toBe(10000);
    expect(ITEM_WEIGHT_MAX_KG).toBe(10000);
    expect(itemValidations(item({ weight: -1 })).hasErrors('weight')).toBe(true);
    expect(itemValidations(item({ length: 10001 })).hasErrors('length')).toBe(true);
  });
  it('rejects a brand longer than SHORT_NAME_LENGTH', () => {
    expect(itemValidations(item({ brand: 'x'.repeat(SHORT_NAME_LENGTH + 1) })).hasErrors('brand')).toBe(true);
  });
  it('rejects a data entry whose key is not a string', () => {
    expect(itemValidations(item({ data: [{ key: 1, value: 'a' }] })).hasErrors('data')).toBe(true);
  });
});
