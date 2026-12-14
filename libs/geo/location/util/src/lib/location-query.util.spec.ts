import { describe, it, expect } from 'vitest';
import { NON_HIERARCHY_LOCATION_TYPES, SHARED_PLACE_TYPES } from '@okr/shared-constants';
import { LocationModel } from '@okr/shared-models';
import { locationListQueries, mergeLocationLists, missingLocationKeys } from './location-query.util';

describe('locationListQueries', () => {
  it('returns the tenant query and a system query that leaves out the hierarchy', () => {
    const [own, shared, ...rest] = locationListQueries('bka');
    expect(rest).toEqual([]);
    expect(own).toEqual([
      { key: 'tenants', operator: 'array-contains', value: 'bka' },
      { key: 'isArchived', operator: '==', value: false },
    ]);
    expect(shared).toEqual([
      { key: 'tenants', operator: 'array-contains', value: 'system' },
      { key: 'isArchived', operator: '==', value: false },
      { key: 'type', operator: 'in', value: [...NON_HIERARCHY_LOCATION_TYPES] },
    ]);
    expect(NON_HIERARCHY_LOCATION_TYPES).not.toContain('city');
    for (const t of SHARED_PLACE_TYPES) expect(NON_HIERARCHY_LOCATION_TYPES).not.toContain(t);
  });

  it('asks only the tenant for a shared-place type', () => {
    const queries = locationListQueries('bka', 'city');
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContainEqual({ key: 'type', operator: '==', value: 'city' });
    expect(queries[0]).toContainEqual({ key: 'tenants', operator: 'array-contains', value: 'bka' });
  });

  it('asks both scopes for the same other type', () => {
    const queries = locationListQueries('bka', 'airport');
    expect(queries).toHaveLength(2);
    for (const q of queries) expect(q).toContainEqual({ key: 'type', operator: '==', value: 'airport' });
    expect(queries[1]).toContainEqual({ key: 'tenants', operator: 'array-contains', value: 'system' });
  });

  it('treats type "all" and undefined as no type filter', () => {
    expect(locationListQueries('bka', 'all')).toEqual(locationListQueries('bka'));
  });
});

describe('mergeLocationLists', () => {
  const loc = (okey: string, name: string, extra: Partial<LocationModel> = {}) =>
    ({ okey, name, ...extra }) as LocationModel;

  it('dedupes by okey and sorts ascending by the field', () => {
    const merged = mergeLocationLists([[loc('a', 'Zug'), loc('b', 'Bern')], [loc('b', 'Bern'), loc('c', 'Aarau')]], 'name', 'asc');
    expect(merged.map(l => l.okey)).toEqual(['c', 'b', 'a']);
  });

  it('sorts descending', () => {
    const merged = mergeLocationLists([[loc('a', 'Zug')], [loc('c', 'Aarau')]], 'name', 'desc');
    expect(merged.map(l => l.okey)).toEqual(['a', 'c']);
  });

  it('keeps the original order for orderBy none', () => {
    const merged = mergeLocationLists([[loc('a', 'Zug')], [loc('c', 'Aarau')]], 'none', 'asc');
    expect(merged.map(l => l.okey)).toEqual(['a', 'c']);
  });
});

describe('missingLocationKeys', () => {
  const loc = (okey: string) => ({ okey }) as LocationModel;

  it('returns the referenced keys the list does not hold, deduped, without empty keys', () => {
    expect(missingLocationKeys([loc('a')], ['a', 'b', '', 'b', undefined, 'c'])).toEqual(['b', 'c']);
  });

  it('returns nothing when everything is held', () => {
    expect(missingLocationKeys([loc('a')], ['a'])).toEqual([]);
  });
});
