import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@angular/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@angular/core')>();
  return { ...actual, inject: vi.fn() };
});

import { inject } from '@angular/core';

import { FirestoreService } from '@okr/shared-data-access';
import { ListingModel, ResourceModel } from '@okr/shared-models';
import { newMarketplaceItem } from '@okr/social-marketplace-util';

import { MarketplaceItemService, newListingKey } from './marketplace-item.service';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyFn<R> = (...args: any[]) => R;
const firestore = {
  createModel: vi.fn<AnyFn<Promise<string>>>(async () => 'L1'),
  updateModel: vi.fn<AnyFn<Promise<string>>>(async () => 'L1'),
  readModelOnce: vi.fn<AnyFn<Promise<unknown>>>(async () => undefined),
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(inject).mockImplementation(((token: unknown) => {
    if (token === FirestoreService) return firestore;
    throw new Error('unexpected inject');
  }) as typeof inject);
});

const listing = Object.assign(new ListingModel('scs'), { okey: 'L1', title: 'Skiff', resourceKey: 'L1' });

describe('MarketplaceItemService.save', () => {
  it('creates resources/<listing okey> for a new own item, synced with the listing', async () => {
    const item = Object.assign(newMarketplaceItem(listing), { brand: 'Empacher' });
    await new MarketplaceItemService().save(item, { ...listing, title: 'Skiff Empacher' } as ListingModel);
    expect(firestore.createModel).toHaveBeenCalledTimes(1);
    const [collection, written] = firestore.createModel.mock.calls[0];
    expect(collection).toBe('resources');
    expect(written).toMatchObject({ okey: 'L1', type: 'marketplace', name: 'Skiff Empacher', brand: 'Empacher' });
    expect((written as ResourceModel).index).toContain('Skiff Empacher');
    expect(firestore.updateModel).not.toHaveBeenCalled();
  });
  it('updates an existing item', async () => {
    firestore.readModelOnce.mockResolvedValueOnce({ okey: 'L1', type: 'marketplace', tenants: ['scs'] });
    await new MarketplaceItemService().save(newMarketplaceItem(listing), listing);
    expect(firestore.updateModel).toHaveBeenCalledTimes(1);
    expect(firestore.updateModel.mock.calls[0][0]).toBe('resources');
    expect(firestore.createModel).not.toHaveBeenCalled();
  });
  it('writes nothing for a linked club resource', async () => {
    const linked = { ...listing, resourceKey: 'rBoat' } as ListingModel;
    expect(await new MarketplaceItemService().save(newMarketplaceItem(linked), linked)).toBeUndefined();
    expect(firestore.createModel).not.toHaveBeenCalled();
    expect(firestore.updateModel).not.toHaveBeenCalled();
  });
});

describe('newListingKey', () => {
  it('returns a fresh 20-character id', () => {
    const a = newListingKey();
    expect(a).toHaveLength(20);
    expect(newListingKey()).not.toBe(a);
  });
});
