/**
 * Pure helpers for the private prospect files (spec 1.209 §4.6).
 */

import { PROSPECT_MILESTONE_KINDS, type ProspectMilestoneKind } from '@okr/shared-models';

/** Tag of a file that belongs to one milestone (`milestone:<kind>`); '' = a general file. */
export const MILESTONE_TAG_PREFIX = 'milestone:';

export function milestoneTag(kind: ProspectMilestoneKind): string {
  return MILESTONE_TAG_PREFIX + kind;
}

/** The milestone kind of a tag, or '' for a general file. */
export function milestoneKindOfTag(tag: string): ProspectMilestoneKind | '' {
  const kind = tag.startsWith(MILESTONE_TAG_PREFIX) ? tag.slice(MILESTONE_TAG_PREFIX.length) : '';
  return (PROSPECT_MILESTONE_KINDS as readonly string[]).includes(kind) ? (kind as ProspectMilestoneKind) : '';
}

/** The `tags` of a comment: the activity type, plus `milestone:<kind>` when it belongs to a milestone. */
export function commentTags(type: string, milestone?: ProspectMilestoneKind): string {
  return milestone ? `${type},${milestoneTag(milestone)}` : type;
}

/** True when the comma-separated `tags` of a comment contain the tag of this milestone. */
export function hasMilestoneTag(tags: string | undefined, kind: ProspectMilestoneKind): boolean {
  return (tags ?? '').split(',').some((t) => t.trim() === milestoneTag(kind));
}

/** The activity type inside a comment's `tags` (the first tag that is not a milestone tag), '' if none. */
export function activityTypeOfTags(tags: string | undefined): string {
  return (tags ?? '').split(',').map((t) => t.trim()).find((t) => t && !t.startsWith(MILESTONE_TAG_PREFIX)) ?? '';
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

/** The storage prefix of one file: everything before the (user-chosen) file name. */
export function prospectFilePathPrefix(tenantId: string, prospectKey: string, fileKey: string): string {
  return `tenant/${tenantId}/prospect/${prospectKey}/files/${fileKey}-`;
}

/**
 * Where the bytes of one prospect file live in the private bucket. The tenant is the app tenant of the
 * uploader (a tenant of the prospect), which the storage rules check against the caller's admin role.
 */
export function prospectFilePath(tenantId: string, prospectKey: string, fileKey: string, fileName: string): string {
  return prospectFilePathPrefix(tenantId, prospectKey, fileKey) + safeFileName(fileName);
}

/**
 * True when `path` is exactly where the file (prospectKey, fileKey) may live: under one of the prospect's
 * tenants, under its own prospect and file key, with a file name that holds no further slash. Never trust
 * a `storagePath` read from a document without this — it decides which object a delete or a read touches.
 * Mirrors the check in `firestore.rules` (`prospectFileOk`).
 */
export function isProspectFilePath(path: string, tenants: readonly string[], prospectKey: string, fileKey: string): boolean {
  if (!prospectKey || !fileKey) return false;
  return tenants.some((t) => {
    if (!t) return false;
    const prefix = prospectFilePathPrefix(t, prospectKey, fileKey);
    return path.startsWith(prefix) && path.length > prefix.length && !path.slice(prefix.length).includes('/');
  });
}
