// apps/functions/src/_storage/person-avatar-path.ts
//
// The one allow-list for admin deletes of a person's avatar upload. An avatar document's `storagePath` is
// client-writable, so every server path that deletes "the file behind an avatar" with admin rights (the
// avatar mirror on person delete, spec 1.212; the GDPR erasure) follows only paths of this exact shape.

// Model type names that can never be a tenant id (mirror of isValidAvatarTenantId in @okr/avatar-util,
// which pulls in Capacitor and is not imported into functions).
const NON_TENANT_NAMES = ['person', 'org', 'location', 'group', 'responsibility', 'resource'];

/**
 * Whether `path` is where an avatar upload of this person lives: `tenant/<tid>/person/<personKey>/avatar/<file>`
 * (see `avatarStorageDir` in @okr/avatar-util). `personKey` is the RAW persons document id.
 */
export function isPersonAvatarPath(path: string, personKey: string): boolean {
  if (personKey === '' || personKey.includes('/') || personKey === '..' || personKey === '.') return false;
  const seg = path.split('/');
  if (seg.length !== 6) return false;
  const [root, tid, type, key, dir, file] = seg;
  if (seg.some((s) => s === '' || s === '..' || s === '.')) return false;
  return root === 'tenant' && !tid.includes('.') && !NON_TENANT_NAMES.includes(tid) && type === 'person' && key === personKey && dir === 'avatar' && file.length > 0;
}
