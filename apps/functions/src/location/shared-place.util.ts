import { SHARED_PLACE_TYPES } from '@okr/shared-constants';

/**
 * A shared place (spec 1.229 §8.2, §10): a `system` location of one of the shared place types.
 * The import script owns every shared avatar, so onLocationWritten leaves these alone, with or
 * without a `wikidata` property. Kept out of location-avatar.util.ts, which must stay free of
 * @okr imports for scripts/backfill-location-avatars.ts (ts-node). `'system'` is SYSTEM_TENANT
 * in @okr/shared-util-core.
 */
export function isImportedSharedPlace(l: { tenants?: string[]; type?: unknown }): boolean {
  return !!l.tenants?.includes('system') && (SHARED_PLACE_TYPES as readonly unknown[]).includes(l.type);
}
