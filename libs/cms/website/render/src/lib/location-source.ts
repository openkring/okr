import type { SectionDoc } from './section-mapper';

/**
 * What a website may read of a Location (spec 1.216 §4.3): name and position, nothing else — never the address,
 * notes, what3words or properties. The loader's output; mapSection reads it from the `locations` map.
 */
export interface PublicLocation {
  name: string;
  latitude: number;
  longitude: number;
}

/** A Firestore document id that can be read by key (no path separator). */
function docId(id: unknown): string {
  return typeof id === 'string' && id.trim() && !id.includes('/') ? id.trim() : '';
}

/**
 * The keys of the Locations a section links to: `zoom.locationKey` of a zoom hero, `centerLocationKey` of a map;
 * `[]` for every other section and for an unlinked one.
 */
export function locationKeysOf(section: SectionDoc | undefined): string[] {
  const props = (section?.properties ?? {}) as Record<string, unknown>;
  if (section?.type === 'hero' && props['variant'] === 'zoom') {
    const key = docId((props['zoom'] as { locationKey?: unknown } | undefined)?.locationKey);
    return key ? [key] : [];
  }
  if (section?.type === 'map') {
    const key = docId(props['centerLocationKey']);
    return key ? [key] : [];
  }
  return [];
}
