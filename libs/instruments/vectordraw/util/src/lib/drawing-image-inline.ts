import { DocumentModelName } from '@okr/shared-models';

/*
 * Pictures placed in a drawing are stored once per tenant (`tenant/<tid>/document/drawing-image-<hash>.<ext>`) and the
 * native document references them by URL (spec 1.239 §5). An SVG shown through `<img>` (the vector section, the list,
 * the PDF) never loads an external `href`, so the stored SVG rendition carries them inline as `data:` URLs (R20).
 * These helpers find exactly those picture references — this tenant's drawing pictures, under a known imgix base or
 * Storage bucket — and nothing else. Pure and DOM-free: used by the client save and by the PDF mode of generateDocument.
 */

/** File name prefix of a picture placed in a drawing (`tenant/<tid>/document/drawing-image-<hash>.<ext>`). */
export const DRAWING_IMAGE_PREFIX = 'drawing-image-';

/**
 * Most picture bytes one SVG rendition may carry inline (15 MB; as base64 about 20 MB, so the SVG stays below the
 * 25 MB the print function reads, see drawing-pdf.ts). A drawing with more fails visibly instead of producing a huge file.
 */
export const DRAWING_INLINE_IMAGES_MAX_BYTES = 15 * 1024 * 1024;
/**
 * Longest SVG (in characters) once its pictures are inline: 20 MB. Counted per occurrence — one picture referenced
 * N times is N copies in the file — so a small picture repeated many times cannot blow the file up.
 */
export const DRAWING_INLINE_SVG_MAX_LENGTH = 20 * 1024 * 1024;
/** Most distinct pictures one drawing may carry inline (a picture that cannot be read counts too). */
export const DRAWING_INLINE_MAX_PICTURES = 200;

const IMAGE_MIME_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
const HREF_ATTRIBUTE = /(\bhref\s*=\s*)(["'])([^"']*)\2/gi;

/** Where a picture may be referenced from: imgix base URLs (no trailing slash) and Storage bucket names. */
export interface DrawingImageSources {
  bases?: string[];
  buckets?: string[];
}

/** A picture reference in SVG markup: the attribute value as written, its storage path, its type and how often it occurs. */
export interface DrawingImageRef {
  url: string;
  path: string;
  mimeType: string;
  count: number;
}

/** Storage path of a picture placed in a drawing: content-addressed, so one file per picture and tenant. */
export function drawingImagePath(tenantId: string, hash: string, ext: string): string {
  return `tenant/${tenantId}/${DocumentModelName}/${DRAWING_IMAGE_PREFIX}${hash}${ext}`;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The picture's path and type when `path` is a drawing picture of this tenant, else undefined. */
function pictureOf(path: string, tenantId: string): { path: string; mimeType: string } | undefined {
  if (!tenantId) return undefined;
  const match = new RegExp(`^tenant/${escapeRegExp(tenantId)}/${DocumentModelName}/${DRAWING_IMAGE_PREFIX}[A-Za-z0-9_-]{1,128}\\.(png|jpg|webp|gif)$`).exec(path);
  return match ? { path, mimeType: IMAGE_MIME_TYPES[match[1]] } : undefined;
}

function decodeSegment(segment: string): string | undefined {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}

/**
 * The storage path of a drawing picture of `tenantId` that `url` points at, or undefined. Accepted forms, exactly:
 * `<base>/<path>` for a listed imgix base (no query), `https://firebasestorage.googleapis.com/v0/b/<bucket>/o/<path>?…`
 * and `https://storage.googleapis.com/<bucket>/<path>?…` for a listed bucket. Anything else — another tenant, another
 * folder, another host (the private imgix source included) — is no match.
 */
export function drawingImagePathOf(url: string, tenantId: string, sources: DrawingImageSources): { path: string; mimeType: string } | undefined {
  const value = (url ?? '').replace(/&amp;/g, '&').trim();
  for (const base of sources.bases ?? []) {
    const prefix = base.replace(/\/+$/, '') + '/';
    if (base && value.startsWith(prefix)) {
      const found = pictureOf(value.substring(prefix.length), tenantId);
      if (found) return found;
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'https:') return undefined;
  const buckets = sources.buckets ?? [];
  if (parsed.host === 'firebasestorage.googleapis.com') {
    const match = /^\/v0\/b\/([^/]+)\/o\/([^/]+)$/.exec(parsed.pathname);
    const path = match ? decodeSegment(match[2]) : undefined;
    return match && path && buckets.includes(match[1]) ? pictureOf(path, tenantId) : undefined;
  }
  if (parsed.host === 'storage.googleapis.com') {
    const match = /^\/([^/]+)\/(.+)$/.exec(parsed.pathname);
    const path = match ? match[2].split('/').map(decodeSegment).join('/') : undefined;
    return match && path && buckets.includes(match[1]) ? pictureOf(path, tenantId) : undefined;
  }
  return undefined;
}

/**
 * Every distinct drawing picture of `tenantId` that an `href` (also `xlink:href`) of the SVG references, with the number
 * of `href`s that name it (what `replaceSvgHrefs` will replace).
 */
export function findDrawingImageRefs(svg: string, tenantId: string, sources: DrawingImageSources): DrawingImageRef[] {
  const refs = new Map<string, DrawingImageRef>();
  const misses = new Set<string>();
  for (const match of (svg ?? '').matchAll(HREF_ATTRIBUTE)) {
    const url = match[3];
    const known = refs.get(url);
    if (known) {
      known.count++;
      continue;
    }
    if (misses.has(url)) continue;
    const found = drawingImagePathOf(url, tenantId, sources);
    if (found) refs.set(url, { url, ...found, count: 1 });
    else misses.add(url);
  }
  return Array.from(refs.values());
}

/**
 * Keeps track of what inlining pictures does to an SVG, before anything is replaced: distinct pictures
 * (`DRAWING_INLINE_MAX_PICTURES`), picture bytes read (`DRAWING_INLINE_IMAGES_MAX_BYTES`) and the length of the result
 * with every occurrence replaced (`DRAWING_INLINE_SVG_MAX_LENGTH`). Each `add*` returns false once a cap is passed.
 */
export class DrawingInlineBudget {
  private bytes = 0;
  private length: number;

  constructor(svgLength: number) {
    this.length = svgLength;
  }

  /** Whether this many distinct pictures may be inlined at all. */
  public static picturesFit(refs: readonly DrawingImageRef[]): boolean {
    return refs.length <= DRAWING_INLINE_MAX_PICTURES;
  }

  /** Picture bytes still allowed. */
  public remainingBytes(): number {
    return Math.max(0, DRAWING_INLINE_IMAGES_MAX_BYTES - this.bytes);
  }

  /** Counts one picture's bytes and its replacement at every occurrence; false when a cap is passed. */
  public add(ref: DrawingImageRef, byteLength: number, replacement: string): boolean {
    this.bytes += byteLength;
    this.length += ref.count * (replacement.length - ref.url.length);
    return this.bytes <= DRAWING_INLINE_IMAGES_MAX_BYTES && this.length <= DRAWING_INLINE_SVG_MAX_LENGTH;
  }

  /** Length of the SVG once the pictures counted so far are inline. */
  public projectedLength(): number {
    return this.length;
  }
}

/** Replaces `href` values that are keys of `replacements` (exact match of the value as written); nothing else changes. */
export function replaceSvgHrefs(svg: string, replacements: Record<string, string>): string {
  return (svg ?? '').replace(HREF_ATTRIBUTE, (all, head: string, quote: string, value: string) => (
    Object.prototype.hasOwnProperty.call(replacements, value) ? `${head}${quote}${replacements[value]}${quote}` : all
  ));
}

/** Bytes as base64 (chunked, so a large picture does not overflow the call stack). DOM-free: `btoa` is global in Node too. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}
