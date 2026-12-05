import { describe, expect, it } from 'vitest';

import { LegacyListing, ListingModel, MarketplaceBoardModel, ResourceModel } from '@okr/shared-models';

import { itemDetailRows, ItemRowLabels, newMarketplaceItem, syncItemWithListing } from './item.util';

const labels: ItemRowLabels = { brand: 'Marke', model: 'Modell', size: 'Masse', weight: 'Gewicht' };
const listing = Object.assign(new ListingModel('la21staefa'), { okey: 'L1', title: 'Spiegelschrank 2 Stk.' });
const board = Object.assign(new MarketplaceBoardModel('la21staefa'), { propertyFields: ['farbe', 'material'] });

describe('newMarketplaceItem', () => {
  it('derives the item from the listing', () => {
    const item = newMarketplaceItem(listing);
    expect(item).toMatchObject({ okey: 'L1', type: 'marketplace', name: 'Spiegelschrank 2 Stk.', subType: '', usage: '' });
    expect(item.tenants).toEqual(['la21staefa']);
  });
});

describe('syncItemWithListing', () => {
  it('copies a changed title and keeps the item fields', () => {
    const item = Object.assign(newMarketplaceItem(listing), { brand: 'Siawood' });
    const synced = syncItemWithListing(item, { ...listing, title: 'Spiegelschrank' } as ListingModel);
    expect(synced).toMatchObject({ name: 'Spiegelschrank', brand: 'Siawood', type: 'marketplace' });
  });
});

describe('itemDetailRows', () => {
  it('lists brand, model, size, weight, then the board fields; empty values left out', () => {
    const item = Object.assign(new ResourceModel('la21staefa'), {
      brand: 'Siawood', model: '', length: 61, width: 13, height: 70, weight: 12,
      data: [{ key: 'material', value: 'Holz' }, { key: 'farbe', value: 'weiss' }],
    });
    expect(itemDetailRows(item, board, listing, labels)).toEqual([
      { key: 'Marke', value: 'Siawood' },
      { key: 'Masse', value: '61 × 13 × 70 cm' },
      { key: 'Gewicht', value: '12 kg' },
      { key: 'farbe', value: 'weiss' },
      { key: 'material', value: 'Holz' },
    ]);
  });
  it('joins only the dimensions above 0', () => {
    const item = Object.assign(new ResourceModel('x'), { length: 120, width: 0, height: 0, weight: 0 });
    expect(itemDetailRows(item, board, listing, labels)).toEqual([{ key: 'Masse', value: '120 cm' }]);
  });
  it('falls back to the legacy listing.properties in board order without an item', () => {
    const legacy: LegacyListing = { ...listing, properties: [{ key: 'material', value: 'Holz' }, { key: 'farbe', value: 'rot' }] };
    expect(itemDetailRows(undefined, board, legacy, labels)).toEqual([
      { key: 'farbe', value: 'rot' },
      { key: 'material', value: 'Holz' },
    ]);
  });
});
