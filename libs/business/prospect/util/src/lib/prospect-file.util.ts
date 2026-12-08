/**
 * Pure helpers for the private prospect files (spec 1.209 §4.6).
 */

/** Tag of a file that belongs to one milestone (`milestone:<kind>`); '' = a general file. */
export const MILESTONE_TAG_PREFIX = 'milestone:';

export function milestoneFileTag(kind: string): string {
  return MILESTONE_TAG_PREFIX + kind;
}

/** The milestone kind of a tag, or '' for a general file. */
export function milestoneKindOfTag(tag: string): string {
  return tag.startsWith(MILESTONE_TAG_PREFIX) ? tag.slice(MILESTONE_TAG_PREFIX.length) : '';
}

/**
 * A file name that is safe inside a storage path: no slashes, no control characters, no leading dots,
 * and not empty. The extension survives.
 */
export function safeFileName(name: string): string {
  const cleaned = name
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/\u0000-\u001f]/g, '_')
    .trim()
    .replace(/^\.+/, '');
  return cleaned === '' ? 'file' : cleaned;
}

/**
 * Where the bytes of one prospect file live in the private bucket. The tenant is the prospect's tenant,
 * which the storage rules check against the caller's admin role.
 */
export function prospectFilePath(tenantId: string, prospectKey: string, fileKey: string, fileName: string): string {
  return `tenant/${tenantId}/prospect/${prospectKey}/files/${fileKey}-${safeFileName(fileName)}`;
}
