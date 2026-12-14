import { LocationModel } from '@okr/shared-models';
import { SHARED_PLACE_TYPES, SYSTEM_TENANT } from '@okr/shared-constants';
import { die, isType } from '@okr/shared-util-core';

export function isLocation(location: unknown, tenantId: string): location is LocationModel {
  return isType(location, new LocationModel(tenantId));
}

/*-------------------------- search index --------------------------------*/
/**
 * Create an index entry for a given person based on its values.
 * @param person the person for which to create the index
 * @returns the index string
 */
export function getLocationIndex(location: LocationModel): string {
  return 'n:' + location.name + ' w:' + location.what3words;
}

export function getLocationIndexInfo(): string {
  return 'n:ame w:hat3words';
}

/** A shared place (municipality, city, region …) is a `system` location of a hierarchy type (spec 1.229). */
export function isSharedPlace(l: Pick<LocationModel, 'tenants' | 'type'>): boolean {
  return l.tenants.includes(SYSTEM_TENANT) && (SHARED_PLACE_TYPES as readonly string[]).includes(l.type);
}
