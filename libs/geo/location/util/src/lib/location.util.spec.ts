import { describe, it, expect, vi, beforeEach } from 'vitest';
import { LocationModel } from '@okr/shared-models';
import * as coreUtils from '@okr/shared-util-core';
import { isLocation, isSharedPlace, placeAncestors, sharedChildren, wikimediaQid } from './location.util';

// Mock shared utility functions
vi.mock('@okr/shared-util-core', async importOriginal => {
  const actual = await importOriginal<typeof coreUtils>();
  return {
    ...actual,
    isType: vi.fn(),
  };
});

describe('Location Utils', () => {
  const mockIsType = vi.mocked(coreUtils.isType);
  const tenantId = 'tenant-1';
  let location: LocationModel;

  beforeEach(() => {
    vi.clearAllMocks();
    location = new LocationModel(tenantId);
    location.okey = 'loc-1';
    location.name = 'Main Office';
    location.latitude = 12345;
    location.longitude = 67890;
    location.what3words = 'bla.bla.bla';
    location.notes = 'Some notes';
  });

  describe('isLocation', () => {
    it('should use the isType utility to check the object type', () => {
      mockIsType.mockReturnValue(true);
      expect(isLocation({}, tenantId)).toBe(true);
      expect(mockIsType).toHaveBeenCalledWith({}, expect.any(LocationModel));

      mockIsType.mockReturnValue(false);
      expect(isLocation({}, tenantId)).toBe(false);
    });
  });

  describe('isSharedPlace', () => {
    it('is true for a system city', () => {
      expect(isSharedPlace({ tenants: ['system'], type: 'city' })).toBe(true);
    });
    it('is false for a tenant-owned city', () => {
      expect(isSharedPlace({ tenants: ['bka'], type: 'city' })).toBe(false);
    });
    it('is false for a system location of a non-place type', () => {
      expect(isSharedPlace({ tenants: ['system'], type: 'airport' })).toBe(false);
    });
  });
  describe('placeAncestors', () => {
    const place = (okey: string, parentKey: string): LocationModel => {
      const l = new LocationModel('system');
      l.okey = okey;
      l.parentKey = parentKey;
      return l;
    };
    const chain = [place('elm', 'glarus-sued'), place('glarus-sued', 'glarus'), place('glarus', 'ch'), place('ch', 'eu'), place('eu', '')];
    const read = (all: LocationModel[]) => async (k: string) => all.find(l => l.okey === k);

    it('returns the chain top first', async () => {
      const res = await placeAncestors(chain[0], read(chain));
      expect(res.map(l => l.okey)).toEqual(['eu', 'ch', 'glarus', 'glarus-sued']);
    });
    it('is empty for a place without parent', async () => {
      expect(await placeAncestors(chain[4], read(chain))).toEqual([]);
    });
    it('stops on a cycle', async () => {
      const a = place('a', 'b');
      const b = place('b', 'a');
      const res = await placeAncestors(a, read([a, b]));
      expect(res.map(l => l.okey)).toEqual(['b']);
    });
    it('stops at a missing parent', async () => {
      const res = await placeAncestors(chain[0], read(chain.slice(0, 2)));
      expect(res.map(l => l.okey)).toEqual(['glarus-sued']);
    });
    it('stops after max steps', async () => {
      const res = await placeAncestors(chain[0], read(chain), 2);
      expect(res.map(l => l.okey)).toEqual(['glarus', 'glarus-sued']);
    });
  });

  describe('wikimediaQid', () => {
    it('takes the Q-id of a Wikimedia avatar path', () => {
      expect(wikimediaQid('general/wikimedia/Q70898.svg')).toBe('Q70898');
    });
    it('is empty for other paths', () => {
      expect(wikimediaQid('general/laender/ch.svg')).toBe('');
      expect(wikimediaQid('')).toBe('');
      expect(wikimediaQid('general/wikimedia/credits.json')).toBe('');
    });
  });

  describe('sharedChildren', () => {
    it('drops tenant places that point at a shared place', () => {
      const a = new LocationModel('system'); a.okey = 'a'; a.type = 'city';
      const b = new LocationModel('bka'); b.okey = 'b'; b.type = 'city';
      expect(sharedChildren([a, b]).map(l => l.okey)).toEqual(['a']);
    });
  });
});
