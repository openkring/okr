import { describe, expect, it } from 'vitest';

import { isImportedSharedPlace } from './shared-place.util';

describe('isImportedSharedPlace', () => {
  it('is true for a system city without a wikidata property', () => {
    expect(isImportedSharedPlace({ tenants: ['system'], type: 'city' })).toBe(true);
  });

  it('is true for every shared place type', () => {
    for (const type of ['continent', 'country', 'region', 'district', 'city', 'locality']) {
      expect(isImportedSharedPlace({ tenants: ['system'], type })).toBe(true);
    }
  });

  it('is false for a tenant city, even with a wikidata property', () => {
    expect(isImportedSharedPlace({ tenants: ['scs'], type: 'city' })).toBe(false);
    expect(isImportedSharedPlace({ tenants: ['scs'], type: 'city', properties: [{ key: 'wikidata', value: 'Q68965' }] } as never)).toBe(false);
  });

  it('is false for a system location of another type, or without tenants', () => {
    expect(isImportedSharedPlace({ tenants: ['system'], type: 'address' })).toBe(false);
    expect(isImportedSharedPlace({ tenants: ['system'] })).toBe(false);
    expect(isImportedSharedPlace({})).toBe(false);
  });
});
