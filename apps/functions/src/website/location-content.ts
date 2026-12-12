// Zoom heroes and maps on websites (spec 1.216 §4.3): the Firestore side of mapSection's hero-zoom / map cases.
// This is the ONLY place a Location leaves Firestore for a published site, so it keeps name, latitude and longitude and
// nothing else — never the address, notes, what3words or properties.
import type { Firestore } from 'firebase-admin/firestore';
import { LocationCollection } from '@okr/shared-models';
import { locationKeysOf, sharesTenant, type PublicLocation, type SectionDoc } from '@okr/cms-website-render';

import { readByKeys } from './group-people';

interface LocationDoc { name?: unknown; latitude?: unknown; longitude?: unknown; tenants?: unknown; isArchived?: unknown }

/**
 * The public data of every Location linked by a hero-zoom or map section among `sections`, keyed by location key.
 * Archived Locations, Locations whose `tenants` do not intersect the site's, and ones without a usable position are left
 * out: the section then falls back to its own snapshot. Sections without a link cause no read.
 */
export async function loadSectionLocations(
  db: Firestore,
  sections: (SectionDoc | undefined)[],
  siteTenants: string[],
): Promise<Map<string, PublicLocation>> {
  const out = new Map<string, PublicLocation>();
  const keys = [...new Set(sections.flatMap((s) => locationKeysOf(s)))];
  const tenants = siteTenants.filter(Boolean);
  if (keys.length === 0 || tenants.length === 0) return out;

  const docs = await readByKeys<LocationDoc>(db, LocationCollection, keys);
  for (const [key, d] of docs) {
    if (d.isArchived === true || !sharesTenant(d.tenants, tenants)) continue;
    const { latitude, longitude } = d;
    if (typeof latitude !== 'number' || typeof longitude !== 'number') continue;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) continue;
    if (latitude === 0 && longitude === 0) continue; // an unset position, as the hero treats it
    out.set(key, { name: typeof d.name === 'string' ? d.name.trim() : '', latitude, longitude });
  }
  return out;
}
