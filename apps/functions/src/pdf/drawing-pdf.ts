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
  bytesToBase64, drawingFileName, DrawingImageSources, DrawingInlineBudget, drawingSvgPath, findDrawingImageRefs,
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

/** Longest time all picture reads of one PDF may take together. */
export const DRAWING_INLINE_DEADLINE_MS = 30_000;

function tooLarge(): HttpsError {
  return new HttpsError('failed-precondition', 'The pictures of the drawing are too large to print', { reason: 'drawing-too-large' });
}

/** `promise`, or `undefined` once `ms` have passed (the read keeps running but is no longer waited for). */
async function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), Math.max(0, ms)); });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Puts the drawing pictures of the caller's tenant inline (R20, defensive for versions saved before the SVG rendition
 * carried them): an `href` whose URL is exactly `tenant/<tid>/document/drawing-image-<hash>.<ext>` under the public imgix
 * source or this project's bucket becomes a `data:` URL read from Storage. Every other href stays as it is (and loads
 * nothing in the `<img>`). A picture that cannot be read stays a URL.
 * Refused with `failed-precondition` / `drawing-too-large` — before anything is replaced — past a `DrawingInlineBudget`
 * cap (200 distinct pictures, unreadable ones included; 15 MB of picture bytes; 20 MB of SVG with every occurrence
 * replaced) or when the reads take longer than `deadlineMs` together.
 */
export async function inlineDrawingImages(
  svg: string,
  tenantId: string,
  sources: DrawingImageSources,
  read: DrawingImageReader,
  deadlineMs: number = DRAWING_INLINE_DEADLINE_MS,
): Promise<string> {
  const refs = findDrawingImageRefs(svg, tenantId, sources);
  if (refs.length === 0) return svg;
  if (!DrawingInlineBudget.picturesFit(refs)) throw tooLarge();
  const budget = new DrawingInlineBudget(svg.length);
  const deadline = Date.now() + deadlineMs;
  const replacements: Record<string, string> = {};
  for (const picture of refs) {
    const left = deadline - Date.now();
    if (left <= 0) throw tooLarge();
    let result: { bytes: Uint8Array | undefined } | 'failed' | undefined;
    try {
      result = await within(read(picture.path, budget.remainingBytes()).then((bytes) => ({ bytes })), left);
    } catch {
      result = 'failed';   // missing or unreadable: the picture is left out of the print, as in the <img> it was before
    }
    if (result === undefined) throw tooLarge();   // the deadline passed while reading
    if (result === 'failed') continue;
    if (result.bytes === undefined) throw tooLarge();
    const dataUrl = `data:${picture.mimeType};base64,${bytesToBase64(result.bytes)}`;
    if (!budget.add(picture, result.bytes.length, dataUrl)) throw tooLarge();
    replacements[picture.url] = dataUrl;
  }
  return replaceSvgHrefs(svg, replacements);
}

/**
 * Reads at most `maxBytes` of a Storage object, exactly as stored: refused (`undefined`) when its metadata says it is
 * larger or stored compressed (`contentEncoding` — `download()` would inflate it past any size check). The download is
 * pinned to the generation the metadata named (a replaced object fails instead of being read unchecked), is not
 * decompressed, asks for at most `maxBytes + 1` bytes and is checked again after it arrived.
 * Storage failures throw as they are.
 */
export async function readBoundedObject(path: string, maxBytes: number): Promise<Buffer | undefined> {
  const [metadata] = await getStorage().bucket().file(path).getMetadata();
  if (metadata.contentEncoding) return undefined;
  if (Number(metadata.size ?? 0) > maxBytes) return undefined;
  const pinned = getStorage().bucket().file(path, metadata.generation !== undefined ? { generation: metadata.generation } : {});
  const [bytes] = await pinned.download({ decompress: false, start: 0, end: maxBytes });
  return bytes.length > maxBytes ? undefined : bytes;
}

/** `DrawingImageReader` on the default bucket (`readBoundedObject`). */
function bucketImageReader(): DrawingImageReader {
  return (path, maxBytes) => readBoundedObject(path, maxBytes);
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

/** Short render timeout of a drawing PDF (every Puppeteer step): a drawing that cannot be drawn in this time fails. */
export const DRAWING_PDF_RENDER_TIMEOUT_MS = 20_000;

/**
 * Where a drawing PDF is: `prepare` (SVG download, pictures inline, page HTML), then the phases `renderDocument` reports:
 * `launch` (browser and page start), `render` (the content in Puppeteer: setContent, pdf), `upload` (PDF stored, URL signed).
 */
export type DrawingPdfPhase = 'prepare' | 'launch' | 'render' | 'upload';

/** Reason of the one `prepare` failure that is the service's: Storage could not deliver the SVG it listed. */
export const DRAWING_STORAGE_UNAVAILABLE = 'drawing-storage-unavailable';

/**
 * Whether a failed drawing PDF gives the rate-limit slot back: only for failures that cannot come from the drawing —
 * the browser start (`launch`), storing the finished PDF (`upload`), and Storage failing to deliver the SVG
 * (`DRAWING_STORAGE_UNAVAILABLE`). Anything else keeps the slot, unknown errors included, and above all every failure
 * while the content is in Puppeteer (timeouts, crashed or closed page): an SVG that is expensive to draw must not get
 * the browser again and again.
 */
export function refundsDrawingPdfSlot(phase: DrawingPdfPhase, err: unknown): boolean {
  if (phase === 'launch' || phase === 'upload') return true;
  if (phase === 'prepare') {
    return err instanceof HttpsError && (err.details as { reason?: string } | undefined)?.reason === DRAWING_STORAGE_UNAVAILABLE;
  }
  return false;
}

/**
 * Runs `work` (download, inline, render) under the drawing-PDF rate limit (R21). Call it right after the cheap checks
 * and before any Storage download. Content managers (contentAdmin, privileged, admin — or the admin claim) are not
 * limited; everybody else gets one PDF per `DRAWING_PDF_MIN_INTERVAL_MS`. `work` passes `onPhase` to `renderDocument`
 * (`RenderOverrides.onPhase`); a failure gives the slot back only when `refundsDrawingPdfSlot` says so.
 * @throws `resource-exhausted` (with `retryAfterSeconds`) when the caller's last PDF is less than a minute old
 */
export async function withDrawingPdfRateLimit<T>(
  userId: string,
  roles: Record<string, unknown> | undefined,
  isAdmin: boolean,
  work: (onPhase: (phase: DrawingPdfPhase) => void) => Promise<T>,
  reserve: typeof reserveRateLimitSlot = reserveRateLimitSlot,
): Promise<T> {
  let phase: DrawingPdfPhase = 'prepare';
  const onPhase = (next: DrawingPdfPhase): void => { phase = next; };
  if (isAdmin || isContentManager(userWithRoles(roles))) return work(onPhase);
  const release = await reserve(userId, DRAWING_PDF_RATE_SCOPE, DRAWING_PDF_MIN_INTERVAL_MS);
  try {
    return await work(onPhase);
  } catch (err) {
    if (refundsDrawingPdfSlot(phase, err)) {
      await release().catch((releaseErr) => console.error('withDrawingPdfRateLimit: slot not given back', releaseErr));
    }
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

/** What the cheap checks found: the readable drawing and its current version's SVG (it exists, size within bounds). */
export interface CheckedDrawingPdf {
  drawing: DrawingModel;
  svgPath: string;
}

/**
 * The cheap part, before the rate-limit slot: reads the drawing (Admin SDK), checks the caller, and asks Storage for the
 * current version's metadata only (it exists, not above `MAX_SVG_BYTES`). Nothing is downloaded here.
 */
export async function checkDrawingPdf(
  drawingKey: string,
  roles: Record<string, unknown> | undefined,
  tenantId: string,
): Promise<CheckedDrawingPdf> {
  const snap = await getFirestore().collection(DrawingCollection).doc(drawingKey).get();
  if (!snap.exists) throw new HttpsError('not-found', 'Drawing not found');
  const drawing = { ...(snap.data() as DrawingModel), okey: drawingKey };
  assertDrawingReadable(drawing, roles, tenantId);
  const svgPath = drawingPdfSvgPath(drawing, tenantId);
  let metadata: { size?: string | number; contentEncoding?: string };
  try {
    [metadata] = await getStorage().bucket().file(svgPath).getMetadata();
  } catch {
    throw new HttpsError('failed-precondition', 'The current version of the drawing cannot be read', { reason: 'drawing-version-missing' });
  }
  if (metadata.contentEncoding) {
    throw new HttpsError('failed-precondition', 'The current version of the drawing is stored compressed', { reason: 'drawing-version-invalid' });
  }
  if (Number(metadata.size ?? 0) > MAX_SVG_BYTES) {
    throw new HttpsError('failed-precondition', 'The drawing is too large to print', { reason: 'drawing-too-large' });
  }
  return { drawing, svgPath };
}

/**
 * The heavy part, under the rate-limit slot: downloads the SVG, puts this tenant's pictures inline and builds the page.
 * @param orientation the caller's choice; else from the drawing's aspect ratio
 */
export async function buildDrawingPdfJob(
  checked: CheckedDrawingPdf,
  tenantId: string,
  orientation?: 'portrait' | 'landscape',
): Promise<DrawingPdfJob> {
  const { drawing, svgPath } = checked;
  let svg: Buffer | undefined;
  try {
    svg = await readBoundedObject(svgPath, MAX_SVG_BYTES);
  } catch (err) {
    // gone or replaced since the check (404 / 412 on the pinned generation): the drawing's doing, the slot is kept
    const code = (err as { code?: number }).code;
    if (code === 404 || code === 412) {
      throw new HttpsError('failed-precondition', 'The current version of the drawing cannot be read', { reason: 'drawing-version-missing' });
    }
    throw new HttpsError('unavailable', 'The current version of the drawing cannot be read just now', { reason: DRAWING_STORAGE_UNAVAILABLE });
  }
  // compressed, replaced since the check or larger than it said: the drawing's doing, not the service's
  if (svg === undefined) {
    throw new HttpsError('failed-precondition', 'The drawing is too large to print', { reason: 'drawing-too-large' });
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
