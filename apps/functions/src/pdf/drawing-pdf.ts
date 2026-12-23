// apps/functions/src/pdf/drawing-pdf.ts
//
// The drawing mode of `generateDocument` (spec 1.239 §9.3): `{ drawingKey }` prints the current version of a drawing.
// The client never sends HTML here: the function reads the drawing, checks the caller against the drawings read rule,
// reads the current version's SVG from Storage itself and wraps it in a fixed page. The raw-HTML admin gate is
// therefore neither needed nor weakened.
//
// The stored SVG is NOT trusted (version files are member-writable and not re-sanitised): it is embedded as an
// `<img src="data:image/svg+xml;base64,…">` — an SVG in an <img> runs no script and loads nothing — and never inlined.
// The page is rendered with all network blocked (raw-HTML path of renderDocument), so not even a data: image can reach out.
// Pictures therefore travel inside the SVG as data: URLs; older versions get this tenant's drawing pictures put inline here.
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { HttpsError } from 'firebase-functions/v2/https';

import { DrawingCollection, DrawingModel, RoleName, UserModel } from '@okr/shared-models';
import { hasRole } from '@okr/shared-util-core';
import {
  bytesToBase64, DRAWING_INLINE_IMAGES_MAX_BYTES, drawingFileName, DrawingImageSources, drawingSvgPath, findDrawingImageRefs,
  replaceSvgHrefs,
} from '@okr/instruments-vectordraw-util';

import type { GenerateDocumentRequest } from './render-document';
import { reserveRateLimitSlot } from './rate-limiter';

/** Which input mode a `generateDocument` request uses. */
export type DocumentRequestMode = 'template' | 'html' | 'drawing';

/** A drawing key is one Firestore document id (letters, digits, `-`, `_`), as template ids are. */
const DRAWING_KEY_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
/** `DrawingModel.updatedAt` as `commitVersion` writes it: an ISO time (it names the version's files). */
const SAVE_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;
/** Largest stored SVG the function prints (a drawing references its pictures by URL; 25 MB is far beyond any real one). */
const MAX_SVG_BYTES = 25 * 1024 * 1024;
/** Public imgix source of the default bucket (as calendar/ocr/matrix use it); the private source is never matched. */
const DRAWING_IMGIX_BASE = process.env['DRAWING_IMGIX_BASE'] || 'https://bkaiser.imgix.net';

/** Reads at most `maxBytes` of a Storage file; resolves undefined when it is larger (nothing is downloaded then). */
export type DrawingImageReader = (path: string, maxBytes: number) => Promise<Uint8Array | undefined>;

/**
 * Puts the drawing pictures of the caller's tenant inline (R20, defensive for versions saved before the SVG rendition
 * carried them): an `href` whose URL is exactly `tenant/<tid>/document/drawing-image-<hash>.<ext>` under the public imgix
 * source or this project's bucket becomes a `data:` URL read from Storage. Every other href stays as it is (and loads
 * nothing in the `<img>`). More than `DRAWING_INLINE_IMAGES_MAX_BYTES` picture bytes in total is refused; a picture that
 * cannot be read stays a URL.
 */
export async function inlineDrawingImages(svg: string, tenantId: string, sources: DrawingImageSources, read: DrawingImageReader): Promise<string> {
  const refs = findDrawingImageRefs(svg, tenantId, sources);
  if (refs.length === 0) return svg;
  const replacements: Record<string, string> = {};
  let total = 0;
  for (const picture of refs) {
    let bytes: Uint8Array | undefined;
    try {
      bytes = await read(picture.path, DRAWING_INLINE_IMAGES_MAX_BYTES - total);
    } catch {
      continue;   // missing or unreadable: the picture is left out of the print, as in the <img> it was before
    }
    if (bytes === undefined || total + bytes.length > DRAWING_INLINE_IMAGES_MAX_BYTES) {
      throw new HttpsError('failed-precondition', 'The pictures of the drawing are too large to print', { reason: 'drawing-too-large' });
    }
    total += bytes.length;
    replacements[picture.url] = `data:${picture.mimeType};base64,${bytesToBase64(bytes)}`;
  }
  return replaceSvgHrefs(svg, replacements);
}

/** `DrawingImageReader` on the default bucket: the size is checked from the metadata before anything is downloaded. */
function bucketImageReader(): DrawingImageReader {
  return async (path, maxBytes) => {
    const file = getStorage().bucket().file(path);
    const [metadata] = await file.getMetadata();
    if (Number(metadata.size ?? 0) > maxBytes) return undefined;
    const [bytes] = await file.download();
    return bytes;
  };
}

/** Roles the drawings rule treats as open to everyone (`pubRole` in firestore.rules). */
const DRAWING_PUBLIC_ROLES: ReadonlySet<string> = new Set(['public', 'none', 'anonymous']);
/** Roles that read any drawing of their tenant (`isContentManager()` in firestore.rules). */
const DRAWING_CONTENT_MANAGERS: readonly RoleName[] = ['contentAdmin', 'privileged', 'admin'];

/** Page margin of a drawing PDF and the A4 content height per orientation (mm), so the drawing fills one page. */
const PAGE_MARGIN_MM = 10;
const CONTENT_HEIGHT_MM: Record<'portrait' | 'landscape', number> = {
  portrait: 297 - 2 * PAGE_MARGIN_MM - 2,
  landscape: 210 - 2 * PAGE_MARGIN_MM - 2,
};

/** The caller as `hasRole` needs it: only the roles held (`true`) count. */
function userWithRoles(roles: Record<string, unknown> | undefined): UserModel {
  return { roles: Object.fromEntries(Object.entries(roles ?? {}).filter(([, held]) => held === true)) } as unknown as UserModel;
}

function isContentManager(user: UserModel): boolean {
  return DRAWING_CONTENT_MANAGERS.some((r) => hasRole(r, user));
}

/** One drawing PDF per user and minute (R21), in its own bucket — receipts and reports keep their allowance. */
export const DRAWING_PDF_MIN_INTERVAL_MS = 60_000;
const DRAWING_PDF_RATE_SCOPE = 'drawingPdf';

/**
 * Runs `render` under the drawing-PDF rate limit (R21): content managers (contentAdmin, privileged, admin — or the
 * admin claim) are not limited; everybody else gets one PDF per `DRAWING_PDF_MIN_INTERVAL_MS`. The slot only counts
 * when the render succeeds: a failed render gives it back, so a retry is possible at once.
 * @throws `resource-exhausted` (with `retryAfterSeconds`) when the caller's last PDF is less than a minute old
 */
export async function withDrawingPdfRateLimit<T>(
  userId: string,
  roles: Record<string, unknown> | undefined,
  isAdmin: boolean,
  render: () => Promise<T>,
  reserve: typeof reserveRateLimitSlot = reserveRateLimitSlot,
): Promise<T> {
  if (isAdmin || isContentManager(userWithRoles(roles))) return render();
  const release = await reserve(userId, DRAWING_PDF_RATE_SCOPE, DRAWING_PDF_MIN_INTERVAL_MS);
  try {
    return await render();
  } catch (err) {
    await release().catch((releaseErr) => console.error('withDrawingPdfRateLimit: slot not given back', releaseErr));
    throw err;
  }
}

/**
 * The input mode of a request: exactly one of `templateId`, `html`, `drawingKey`. A drawing key must be a plain
 * document id (Firestore would normalise `x/` to `x`). Throws `invalid-argument` otherwise.
 */
export function assertDocumentRequestMode(req: Pick<GenerateDocumentRequest, 'templateId' | 'html' | 'drawingKey'>): DocumentRequestMode {
  const { templateId, html, drawingKey } = req ?? {};
  const given = [!!templateId, !!html, drawingKey !== undefined && drawingKey !== null && drawingKey !== ''].filter(Boolean).length;
  if (given === 0) throw new HttpsError('invalid-argument', 'Provide either templateId, html or drawingKey');
  if (given > 1) throw new HttpsError('invalid-argument', 'Provide only one of templateId, html or drawingKey');
  if (templateId) return 'template';
  if (html) return 'html';
  if (typeof drawingKey !== 'string' || !DRAWING_KEY_PATTERN.test(drawingKey)) {
    throw new HttpsError('invalid-argument', 'Invalid drawingKey');
  }
  return 'drawing';
}

/**
 * Whether the caller may read the drawing — the drawings read rule (firestore.rules) and the client's `canViewDrawing`:
 * a public role ('public', 'none', 'anonymous') is open to everyone, a content manager (contentAdmin, privileged, admin)
 * reads every drawing, else the caller needs `roleNeeded` (absent = 'registered'). Stricter than the rule in one point:
 * the drawing must belong to the caller's tenant even when public (the PDF is printed for that tenant).
 * Throws `permission-denied`.
 */
export function assertDrawingReadable(
  drawing: { roleNeeded?: RoleName | string; tenants?: string[] },
  roles: Record<string, unknown> | undefined,
  tenantId: string,
): void {
  if (!tenantId || !(drawing.tenants ?? []).includes(tenantId)) {
    throw new HttpsError('permission-denied', 'Drawing belongs to another tenant');
  }
  const role = drawing.roleNeeded || 'registered';
  if (DRAWING_PUBLIC_ROLES.has(role)) return;
  const user = userWithRoles(roles);
  if (hasRole(role as RoleName, user) || isContentManager(user)) return;
  throw new HttpsError('permission-denied', 'Missing the role this drawing needs');
}

/**
 * Storage path of the current version's SVG: `drawingSvgPath(tenant, key, updatedAt)`, the rule the client uses too.
 * Built from the drawing's own key and tenant, so the path stays under this drawing's prefix. An archived drawing is
 * `not-found`; one without a saved version is `failed-precondition`.
 */
export function drawingPdfSvgPath(drawing: Pick<DrawingModel, 'okey' | 'documentKey' | 'updatedAt' | 'isArchived'>, tenantId: string): string {
  if (drawing.isArchived) throw new HttpsError('not-found', 'Drawing not found');
  if (!drawing.documentKey || !drawing.updatedAt) {
    throw new HttpsError('failed-precondition', 'The drawing has no saved version yet', { reason: 'drawing-empty' });
  }
  if (!SAVE_TIME_PATTERN.test(drawing.updatedAt)) {
    throw new HttpsError('failed-precondition', 'The drawing has no readable version', { reason: 'drawing-version-invalid' });
  }
  return drawingSvgPath(tenantId, drawing.okey, drawing.updatedAt);
}

/** Page orientation for a drawing of this size: landscape when wider than high, else portrait. */
export function drawingPageOrientation(width: number, height: number): 'portrait' | 'landscape' {
  return width > 0 && height > 0 && width > height ? 'landscape' : 'portrait';
}

function escapeHtml(text: string): string {
  return (text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * The fixed page of a drawing PDF: the (escaped) name as title and the SVG as a `data:` image scaled to the rest of one
 * A4 page. The SVG is never inlined (see the file comment).
 */
export function buildDrawingPdfHtml(svg: string, title: string, orientation: 'portrait' | 'landscape' = 'portrait'): string {
  const name = escapeHtml(title);
  const src = `data:image/svg+xml;base64,${Buffer.from(svg ?? '', 'utf8').toString('base64')}`;
  return '<html><head><style>'
    + 'html,body{margin:0;padding:0;font-family:Helvetica,Arial,sans-serif;color:#222;}'
    + `.page{display:flex;flex-direction:column;height:${CONTENT_HEIGHT_MM[orientation]}mm;}`
    + 'h1{font-size:12pt;font-weight:600;margin:0 0 4mm 0;}'
    + '.frame{flex:1;min-height:0;}'
    + 'img{display:block;width:100%;height:100%;object-fit:contain;}'
    + '</style></head><body><div class="page">'
    + `<h1>${name}</h1>`
    + `<div class="frame"><img src="${src}" alt="${name}" /></div>`
    + '</div></body></html>';
}

/** What `generateDocument` renders for a drawing: the page and its render options. */
export interface DrawingPdfJob {
  html: string;
  orientation: 'portrait' | 'landscape';
  filename: string;
  margin: { top: string; bottom: string; left: string; right: string };
}

/**
 * Reads the drawing (Admin SDK), checks the caller, reads the current version's SVG from Storage and builds the page.
 * @param orientation the caller's choice; else from the drawing's aspect ratio
 */
export async function prepareDrawingPdf(
  drawingKey: string,
  roles: Record<string, unknown> | undefined,
  tenantId: string,
  orientation?: 'portrait' | 'landscape',
): Promise<DrawingPdfJob> {
  const snap = await getFirestore().collection(DrawingCollection).doc(drawingKey).get();
  if (!snap.exists) throw new HttpsError('not-found', 'Drawing not found');
  const drawing = { ...(snap.data() as DrawingModel), okey: drawingKey };
  assertDrawingReadable(drawing, roles, tenantId);
  const path = drawingPdfSvgPath(drawing, tenantId);

  const file = getStorage().bucket().file(path);
  let svg: Buffer;
  try {
    const [metadata] = await file.getMetadata();
    if (Number(metadata.size ?? 0) > MAX_SVG_BYTES) {
      throw new HttpsError('failed-precondition', 'The drawing is too large to print', { reason: 'drawing-too-large' });
    }
    [svg] = await file.download();
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    throw new HttpsError('failed-precondition', 'The current version of the drawing cannot be read', { reason: 'drawing-version-missing' });
  }

  const sources: DrawingImageSources = { bases: [DRAWING_IMGIX_BASE], buckets: [getStorage().bucket().name] };
  const selfContained = await inlineDrawingImages(svg.toString('utf8'), tenantId, sources, bucketImageReader());

  const pageOrientation = orientation ?? drawingPageOrientation(drawing.width, drawing.height);
  const margin = `${PAGE_MARGIN_MM}mm`;
  return {
    html: buildDrawingPdfHtml(selfContained, drawing.name ?? '', pageOrientation),
    orientation: pageOrientation,
    filename: drawingFileName(drawing.name ?? '', 'pdf'),
    margin: { top: margin, bottom: margin, left: margin, right: margin },
  };
}
