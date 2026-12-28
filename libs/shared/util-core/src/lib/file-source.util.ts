import {
  AUDIO_MIMETYPES,
  DEFAULT_ACCEPT_ATTRIBUTE,
  DEFAULT_MIMETYPES,
  IMAGE_ACCEPT_ATTRIBUTE,
  IMAGE_MIMETYPES,
  RECEIPT_MIMETYPES,
  VIDEO_MIMETYPES,
} from '@okr/shared-constants';
import { resolveMimeType } from './file.util';
import type { ImageAudience } from './photo-declaration.util';

/** Where a file can come from: the device's file dialog, its photo library, its camera, its clipboard, or the app's own storage. */
export type FileSource = 'upload' | 'gallery' | 'camera' | 'clipboard' | 'storage';
/** What kind of file is wanted; decides the accepted types and the offered sources. */
export type FilePreset = 'image' | 'document' | 'receipt' | 'svg' | 'video' | 'audio';
export type PickerPlatform = 'web' | 'ios' | 'android';

export interface FileSourceOptions {
  preset: FilePreset;
  multiple: boolean;
  max?: number;
  audience?: ImageAudience;
  sources?: readonly FileSource[];
  /**
   * The accepted types of this site, an explicit OVERRIDE of the preset's list (the site's list is the
   * authority): mime types, plus bare extensions (`.eml`) that only the web `accept` uses; `'*\/*'` = any file.
   * Omitted = the preset's list.
   */
  mimeTypes?: readonly string[];
  storage?: 'reference' | 'copy';
}

const ALL_SOURCES: readonly FileSource[] = ['upload', 'gallery', 'camera', 'clipboard', 'storage'];

export const FILE_PRESETS: Record<FilePreset, { mimeTypes: readonly string[]; accept: string; sources: readonly FileSource[] }> = {
  image: { mimeTypes: IMAGE_MIMETYPES, accept: IMAGE_ACCEPT_ATTRIBUTE, sources: ALL_SOURCES },
  // gallery/camera: a phone photo of a paper is a document too (native apps only, see availableSources)
  document: { mimeTypes: DEFAULT_MIMETYPES, accept: DEFAULT_ACCEPT_ATTRIBUTE, sources: ALL_SOURCES },
  receipt: { mimeTypes: RECEIPT_MIMETYPES, accept: [...RECEIPT_MIMETYPES, '.heic', '.heif'].join(','), sources: ['upload', 'gallery', 'camera', 'clipboard'] },
  svg: { mimeTypes: ['image/svg+xml'], accept: 'image/svg+xml', sources: ['upload'] },
  video: { mimeTypes: VIDEO_MIMETYPES, accept: VIDEO_MIMETYPES.join(','), sources: ['upload', 'gallery'] },
  audio: { mimeTypes: AUDIO_MIMETYPES, accept: AUDIO_MIMETYPES.join(','), sources: ['upload'] },
};

/**
 * The sources to offer, always in the order upload, gallery, camera, clipboard, storage.
 * `opts.sources` only narrows the preset's sources, never widens them. The web has no gallery/camera
 * (the file dialog covers both), an anonymous visitor has no storage, and a `pickFiles` call (`files`)
 * can only use storage when the picked file can be copied out of it. The clipboard is offered where the
 * caller says images can be read from it (`clipboard`) and the site takes PNG, the format it delivers.
 */
export function availableSources(
  opts: Pick<FileSourceOptions, 'preset' | 'sources' | 'mimeTypes'>,
  platform: PickerPlatform,
  opts2: { anonymous?: boolean; copyAvailable?: boolean; files?: boolean; clipboard?: boolean } = {},
): FileSource[] {
  const preset = FILE_PRESETS[opts.preset].sources;
  return ALL_SOURCES.filter((s) => {
    if (!preset.includes(s)) return false;
    if (opts.sources && !opts.sources.includes(s)) return false;
    if ((s === 'gallery' || s === 'camera') && platform === 'web') return false;
    if (s === 'clipboard' && !(opts2.clipboard && takesPng(opts))) return false;
    if (s === 'storage' && opts2.anonymous) return false;
    if (s === 'storage' && opts2.files && !opts2.copyAvailable) return false;
    return true;
  });
}

function takesPng(opts: Pick<FileSourceOptions, 'preset' | 'mimeTypes'>): boolean {
  const { accept } = acceptFor(opts.preset, opts.mimeTypes);
  return accept === '' || accept.split(',').some((t) => t === 'image/png' || t === 'image/*');
}

const BARE_EXTENSIONS: Record<string, string> = { 'image/heic': '.heic', 'image/heif': '.heif', 'image/webp': '.webp' };

/**
 * The accepted types of a preset: `accept` for the `<input accept>` attribute (mime types plus bare
 * extensions, for browsers that report an empty type), `nativeTypes` for the native picker (mime types only).
 * `mimeTypes` REPLACES the preset list (a tenant's banner formats, a contract's odt/eml, a RAG text list):
 * bare extensions in it go into `accept` only, `'*\/*'` means any file (empty `accept`, no native filter).
 */
export function acceptFor(preset: FilePreset, mimeTypes?: readonly string[]): { accept: string; nativeTypes: string[] } {
  const p = FILE_PRESETS[preset];
  if (!mimeTypes) return { accept: p.accept, nativeTypes: [...p.mimeTypes] };
  if (mimeTypes.includes('*/*')) return { accept: '', nativeTypes: [] };
  const tokens = [...new Set(mimeTypes.map((t) => t.trim()).filter(Boolean))];
  const nativeTypes = tokens.filter((t) => !t.startsWith('.'));
  const listed = new Set(tokens.filter((t) => t.startsWith('.')));
  const extensions = nativeTypes.map((t) => BARE_EXTENSIONS[t]).filter((e): e is string => !!e && !listed.has(e));
  return { accept: [...nativeTypes, ...listed, ...extensions].join(','), nativeTypes };
}

/** Whether a file passes an `accept` list; an empty `file.type` falls back to the extension. */
export function matchesAccept(file: File, accept: string): boolean {
  const tokens = accept.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (tokens.length === 0 || tokens.includes('*/*')) return true;
  const name = file.name.toLowerCase();
  const type = (file.type || resolveMimeType(file.name, '')).toLowerCase();
  return tokens.some((t) => {
    if (t.startsWith('.')) return name.endsWith(t);
    if (t.endsWith('/*')) return type.startsWith(t.slice(0, -1));
    return type === t;
  });
}

/** Keep as many files as still fit under `max` (counting `existing` ones already there). */
export function capFiles<T>(files: T[], max: number | undefined, existing = 0): { kept: T[]; dropped: number } {
  if (max === undefined) return { kept: files, dropped: 0 };
  const room = Math.max(0, max - existing);
  const kept = files.slice(0, room);
  return { kept, dropped: files.length - kept.length };
}

export type UploadErrorReason = 'network' | 'too_large' | 'denied' | 'cancelled' | 'unknown';

/** A Storage error code reduced to what a person can act on. */
export function uploadErrorReason(code: string): UploadErrorReason {
  switch (code) {
    case 'storage/retry-limit-exceeded':
    case 'storage/unknown':
      return 'network';
    case 'storage/quota-exceeded':
      return 'too_large';
    case 'storage/unauthorized':
    case 'storage/unauthorized-app':
      return 'denied';
    case 'storage/canceled':
      return 'cancelled';
    default:
      return 'unknown';
  }
}
