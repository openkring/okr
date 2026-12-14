import { LocationModel } from '@okr/shared-models';
import { SHARED_PLACE_TYPES } from '@okr/shared-constants';
import { SYSTEM_TENANT, die, isType } from '@okr/shared-util-core';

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

/**
 * The ancestors of a place, top first (continent … parent), without the place itself.
 * Stops at the top (parentKey ''), at a missing document, at a repeated key (a cycle) and after `max` steps.
 */
export async function placeAncestors(
  location: LocationModel,
  read: (okey: string) => Promise<LocationModel | undefined>,
  max = 6,
): Promise<LocationModel[]> {
  const seen = new Set<string>([location.okey]);
  const chain: LocationModel[] = [];
  let key = location.parentKey;
  while (key && chain.length < max && !seen.has(key)) {
    seen.add(key);
    const parent = await read(key);
    if (!parent) break;
    chain.push(parent);
    key = parent.parentKey;
  }
  return chain.reverse();
}

/** The Wikidata Q-id of an avatar under `general/wikimedia/<Q-id>.svg`, '' for any other path. */
export function wikimediaQid(storagePath: string | undefined): string {
  return /^general\/wikimedia\/(Q\d+)\.svg$/.exec(storagePath ?? '')?.[1] ?? '';
}

/** What `general/wikimedia/credits.json` records per Q-id: who made the picture and under which licence. */
export interface PlaceCredit {
  author: string;
  licence: string;
  licenceUrl: string;
  source: string;
}

/** Of the places below a shared place only the shared ones are shown: tenant places may point at it too, and stay editable elsewhere. */
export function sharedChildren(children: LocationModel[]): LocationModel[] {
  return children.filter(c => isSharedPlace(c));
}
