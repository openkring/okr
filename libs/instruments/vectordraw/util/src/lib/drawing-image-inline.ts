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
 * 25 MB storage upload cap). A drawing with more fails visibly instead of producing a huge file.
 */
export const DRAWING_INLINE_IMAGES_MAX_BYTES = 15 * 1024 * 1024;

const IMAGE_MIME_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
const HREF_ATTRIBUTE = /(\bhref\s*=\s*)(["'])([^"']*)\2/gi;

/** Where a picture may be referenced from: imgix base URLs (no trailing slash) and Storage bucket names. */
export interface DrawingImageSources {
  bases?: string[];
  buckets?: string[];
}

/** A picture reference in SVG markup: the attribute value as written, its storage path and its type. */
export interface DrawingImageRef {
  url: string;
  path: string;
  mimeType: string;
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

/** Every distinct drawing picture of `tenantId` that an `href` (also `xlink:href`) of the SVG references. */
export function findDrawingImageRefs(svg: string, tenantId: string, sources: DrawingImageSources): DrawingImageRef[] {
  const refs = new Map<string, DrawingImageRef>();
  for (const match of (svg ?? '').matchAll(HREF_ATTRIBUTE)) {
    const url = match[3];
    if (refs.has(url)) continue;
    const found = drawingImagePathOf(url, tenantId, sources);
    if (found) refs.set(url, { url, ...found });
  }
  return Array.from(refs.values());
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
