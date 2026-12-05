import type { UhuLibraryEntryModel } from '@okr/shared-models';

/** The largest video an author can upload to a library entry: 200 MB. */
export const UHU_VIDEO_MAX_BYTES = 209715200;
export const UHU_VIDEO_EXTENSIONS = ['mp4', 'mov', 'webm'] as const;
export type UhuVideoExtension = (typeof UHU_VIDEO_EXTENSIONS)[number];

/** The last extension of a file name, lower-cased, when it is an accepted video type. */
export function uhuVideoExtension(fileName: string): UhuVideoExtension | undefined {
  const dot = (fileName ?? '').lastIndexOf('.');
  if (dot < 0) return undefined;
  const ext = fileName.slice(dot + 1).toLowerCase();
  return (UHU_VIDEO_EXTENSIONS as readonly string[]).includes(ext) ? (ext as UhuVideoExtension) : undefined;
}

export function uhuEntryVideoPath(entryKey: string, id: string, ext: UhuVideoExtension): string {
  return `uhu/library/${entryKey}/${id}.${ext}`;
}

/** True only for exactly `uhu/library/<entryKey>/<uuid>.(mp4|mov|webm)` of that very entry. */
export function isUhuEntryVideoPath(entryKey: string, path: string): boolean {
  if (!entryKey || entryKey.includes('/') || typeof path !== 'string') return false;
  const prefix = `uhu/library/${entryKey}/`;
  if (!path.startsWith(prefix)) return false;
  return /^[0-9a-f-]{36}\.(mp4|mov|webm)$/.test(path.slice(prefix.length));
}

/**
 * True when an entry may be submitted for review as far as its video goes: a guide always; a video entry only with a
 * source (a hosted link or an uploaded file). A video draft may lack one until the author uploads it.
 */
export function hasUhuVideoSource(entry: Pick<UhuLibraryEntryModel, 'kind' | 'videoUrl' | 'videoDocumentKey'>): boolean {
  return entry.kind !== 'video' || (entry.videoUrl ?? '') !== '' || (entry.videoDocumentKey ?? '') !== '';
}

export function checkUhuVideoFile(file: { name: string; size: number }): 'ok' | 'type' | 'size' {
  if (!uhuVideoExtension(file.name)) return 'type';
  return file.size > UHU_VIDEO_MAX_BYTES ? 'size' : 'ok';
}

export type UhuVideoAccess = 'reader' | 'author' | 'moderator';

/**
 * Who may get a signed URL of an entry's uploaded video: a moderator always; the author unless the entry is hidden
 * or archived; a reader of a published, non-archived entry (the callable still requires a UHU caller).
 */
export function canSignUhuEntryVideo(
  entry: Pick<UhuLibraryEntryModel, 'state' | 'isArchived' | 'authorPersonKey'>,
  caller: { personKey: string; isModerator: boolean },
): UhuVideoAccess | undefined {
  if (caller.isModerator) return 'moderator';
  const live = !entry.isArchived && entry.state !== 'hidden';
  if (live && caller.personKey !== '' && entry.authorPersonKey === caller.personKey) return 'author';
  if (!entry.isArchived && entry.state === 'published') return 'reader';
  return undefined;
}

/** The signed playback of an entry video (`signUhuEntryVideo`). */
export interface UhuSignedVideo {
  posterUrl: string;
  url: string;
  expires: number;
}
