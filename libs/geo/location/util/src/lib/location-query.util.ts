import { NON_HIERARCHY_LOCATION_TYPES, SHARED_PLACE_TYPES } from '@okr/shared-constants';
import { DbQuery, LocationModel } from '@okr/shared-models';
import { SYSTEM_TENANT } from '@okr/shared-util-core';

/**
 * The queries behind a tenant's location list (spec 1.229 §9). The shared hierarchy places
 * (`SHARED_PLACE_TYPES`, ~13'000 documents tagged `system`) are never loaded in bulk:
 * 1. the tenant's own locations, any type;
 * 2. the shared (`system`) locations of the other types only — omitted when a shared-place type is asked for.
 * Firestore has no OR across `array-contains` clauses, hence two queries to be merged by the caller.
 * @param type a concrete type to filter by; undefined or 'all' for every type
 */
export function locationListQueries(tenantId: string, type?: string): DbQuery[][] {
  const concrete = type && type !== 'all' ? type : undefined;
  const typeFilter: DbQuery[] = concrete ? [{ key: 'type', operator: '==', value: concrete }] : [];
  const own: DbQuery[] = [
    { key: 'tenants', operator: 'array-contains', value: tenantId },
    { key: 'isArchived', operator: '==', value: false },
    ...typeFilter,
  ];
  if (concrete && (SHARED_PLACE_TYPES as readonly string[]).includes(concrete)) return [own];
  const shared: DbQuery[] = [
    { key: 'tenants', operator: 'array-contains', value: SYSTEM_TENANT },
    { key: 'isArchived', operator: '==', value: false },
    concrete
      ? { key: 'type', operator: '==', value: concrete }
      : { key: 'type', operator: 'in', value: [...NON_HIERARCHY_LOCATION_TYPES] },
  ];
  return [own, shared];
}

/**
 * Merges the result lists of `locationListQueries`: a document is kept once (by okey) and the
 * result is sorted by `orderBy` like the Firestore query would be. 'none' keeps query order.
 */
export function mergeLocationLists(lists: LocationModel[][], orderBy: string, sortOrder: string): LocationModel[] {
  const byKey = new Map<string, LocationModel>();
  for (const list of lists) for (const loc of list) if (!byKey.has(loc.okey)) byKey.set(loc.okey, loc);
  const merged = [...byKey.values()];
  if (orderBy === 'none') return merged;
  const dir = sortOrder === 'desc' ? -1 : 1;
  const field = (l: LocationModel) => (l as unknown as Record<string, unknown>)[orderBy];
  return merged.sort((a, b) => {
    const x = field(a), y = field(b);
    if (x === y) return 0;
    if (x === undefined || x === null) return -dir;   // Firestore: missing/null sort first ascending
    if (y === undefined || y === null) return dir;
    return (x < y ? -1 : 1) * dir;
  });
}

/**
 * The referenced location keys that `known` does not hold (deduped, empty/undefined dropped) — the
 * ones a caller must read by key because the list leaves shared places out (spec 1.229 §9).
 */
export function missingLocationKeys(known: LocationModel[], keys: (string | undefined)[]): string[] {
  const have = new Set(known.map(l => l.okey));
  return [...new Set(keys.filter((k): k is string => !!k && !have.has(k)))];
}
