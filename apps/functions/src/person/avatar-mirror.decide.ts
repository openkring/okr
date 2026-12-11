// apps/functions/src/person/avatar-mirror.decide.ts
//
// Pure decision half of the avatar mirror (planning/specs/2026-12-11-avatar-tenancy-spec.md §3.1, §4.2):
// the shared portrait `avatars/person.<okey>` carries the same `tenants` as its person.

import { sameTenants } from './account-mirror.decide';

const SHARED_PREFIX = 'person.';

/** 'person.p1' → 'p1'. Overrides ('scs.person.p1') and other parents ('org.x') → undefined. */
export function personKeyOfSharedAvatarId(id: string): string | undefined {
  if (!id.startsWith(SHARED_PREFIX) || id.length === SHARED_PREFIX.length) return undefined;
  return id.slice(SHARED_PREFIX.length);
}

/**
 * The `tenants` the portrait must get, or undefined when nothing changes. `system` and `''` are never
 * copied (a portrait is never fleet-wide, §3.1). A person without a tenants field, or with no real tenant
 * left (the erasure's job), never rewrites the portrait.
 */
export function avatarTenantsPatch(personTenants: string[] | undefined, avatarTenants: string[] | undefined): string[] | undefined {
  const tenants = (personTenants ?? []).filter((t) => t !== '' && t !== 'system');
  if (tenants.length === 0) return undefined;
  return sameTenants(tenants, avatarTenants) ? undefined : tenants;
}

/** Avatar document ids of a (deleted) person: the shared portrait and one override per tenant. */
export function avatarOverrideIds(personKey: string, tenants: string[] | undefined): string[] {
  const own = (tenants ?? []).filter((t) => t.length > 0 && t !== 'system');
  return [`${SHARED_PREFIX}${personKey}`, ...own.map((t) => `${t}.${SHARED_PREFIX}${personKey}`)];
}

// Model type names that can never be a tenant id (mirror of isValidAvatarTenantId in @okr/avatar-util,
// which pulls in Capacitor and is not imported into functions).
const NON_TENANT_NAMES = ['person', 'org', 'location', 'group', 'responsibility', 'resource'];

/**
 * Whether `path` is where an avatar upload of this person lives: `tenant/<tid>/person/<personKey>/avatar/<file>`.
 * `storagePath` is client-writable, so the admin delete only follows paths of exactly this shape.
 */
export function isPersonAvatarPath(path: string, personKey: string): boolean {
  if (personKey === '' || personKey.includes('/') || personKey === '..' || personKey === '.') return false;
  const seg = path.split('/');
  if (seg.length !== 6) return false;
  const [root, tid, type, key, dir, file] = seg;
  if (seg.some((s) => s === '' || s === '..' || s === '.')) return false;
  return root === 'tenant' && !tid.includes('.') && !NON_TENANT_NAMES.includes(tid) && type === 'person' && key === personKey && dir === 'avatar' && file.length > 0;
}
