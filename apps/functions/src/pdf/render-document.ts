// apps/functions/src/pdf/render-document.ts
import * as os from 'os';
import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { getStorage } from 'firebase-admin/storage';
import { getFirestore } from 'firebase-admin/firestore';
import type { Firestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import * as logger from 'firebase-functions/logger';
// handlebars and html-to-docx are imported dynamically inside the handler so they
// are not loaded at cold start (Firebase gen2 loads this shared bundle for every
// function; top-level heavy imports OOM low-memory functions — see browser-pool.ts).

import {
  InvoiceCollection,
  TemplateCollection,
  TemplateVersionSubcollection,
  DocGenerationCollection,
  TemplateModel,
  TemplateVersionModel,
  DocGenerationModel,
} from '@okr/shared-models';
import { registerHelpers } from './handlebars-helpers';
import { getBrowser } from './browser-pool';
import { compileTemplate } from './template-cache';
import { resolvePayee, renderQrSlipSvg, buildQrSlipPageHtml } from './qr-slip';
import { buildQrSlipData, type QrPayee, selectSlipAccount, SlipAccountError } from '@okr/shared-util-functions';
import { resolveAssetUrls } from './asset-resolver';
import { sanitizeHtml } from './sanitize';
import { drawAddressGuide, toAddressGuideSide } from './address-guide';

// Handlebars helpers are registered lazily on first use (not at cold start) so the
// shared bundle does not load handlebars for non-pdf functions.
let helpersRegistered = false;
async function ensureHelpers(): Promise<void> {
  if (helpersRegistered) return;
  await registerHelpers();
  helpersRegistered = true;
}

/** The QR reference of the invoice a document is printed for; '' when none is named. */
async function readInvoiceReference(db: Firestore, tenantId: string, invoiceKey: unknown): Promise<string> {
  if (typeof invoiceKey !== 'string' || !invoiceKey) return '';
  const snap = await db.collection(InvoiceCollection).doc(invoiceKey).get();
  if (!snap.exists) throw new HttpsError('not-found', `Invoice ${invoiceKey} not found`);
  const tenants = (snap.data()?.['tenants'] as string[] | undefined) ?? [];
  if (!tenants.includes(tenantId)) throw new HttpsError('permission-denied', 'Invoice belongs to another tenant');
  return (snap.data()?.['paymentReference'] as string | undefined) ?? '';
}

export interface GenerateDocumentRequest {
  templateId?: string;
  templateVersion?: number;
  payload?: Record<string, unknown>;
  html?: string;
  /**
   * Drawing mode (spec 1.239 §9.3): print the current version of this drawing. Exclusive with `templateId` and `html`;
   * the callable reads the drawing and its SVG itself and renders a fixed page (see drawing-pdf.ts) — never client HTML.
   */
  drawingKey?: string;
  options?: {
    outputFormat?: 'pdf' | 'docx' | 'html';
    format?: 'A4' | 'A5' | 'Letter';
    orientation?: 'portrait' | 'landscape';
    margin?: { top?: string; bottom?: string; left?: string; right?: string };
    filename?: string;
    storageMode?: 'persist' | 'ephemeral';
    metadata?: { entityType?: string; entityId?: string };
    /** outline this envelope address window on page 1 (template editor preview only) */
    addressGuide?: 'left' | 'right';
  };
}

export interface GenerateDocumentResponse {
  url: string;
  storagePath: string;
  filename: string;
  sizeBytes: number;
  outputFormat: 'pdf' | 'docx' | 'html';
  generatedAt: string;
  templateVersion?: number;
  generationId: string;
}

/**
 * In-process storage target. Only server code may pass it (never derived from a client
 * request): the file goes to `bucket` at `path`, no `docGenerations` audit, `url` is ''.
 */
type Bucket = ReturnType<ReturnType<typeof getStorage>['bucket']>;

export interface RenderSink {
  bucket: Bucket;
  path: string;
}

/**
 * Server-side render overrides (never derived from a client request). `payee` replaces the org payee
 * resolved from the template (a trainer invoices in his own name, spec 1.167 §8); `attachQrSlip` replaces
 * the template's flag (the trainer's profile decides whether his invoice carries a slip), `qrSlipWithAmount` the one for its amount.
 */
export interface RenderOverrides {
  payee?: QrPayee;
  attachQrSlip?: boolean;
  qrSlipWithAmount?: boolean;
  /**
   * Told when rendering moves on: `launch` once the HTML is built and the renderer is started (browser, page),
   * `render` right before the content is handed to it (`setContent`, DOCX conversion, HTML write), `upload` once the
   * file is written. Lets a caller tell failures of the service from failures of the content. Changes nothing itself.
   */
  onPhase?: (phase: 'launch' | 'render' | 'upload') => void;
  /** Timeout of every Puppeteer step of this render (setContent, pdf); default: Puppeteer's 30 s. */
  renderTimeoutMs?: number;
}

/**
 * The rendering core of `generateDocument`, callable in-process (the workflow engine
 * must not call its own HTTPS endpoint). Authentication, the raw-HTML admin check and
 * the rate limit stay in the callable wrapper; this function assumes them done.
 */
export async function renderDocument(
  req: GenerateDocumentRequest,
  uid: string,
  tenantId: string,
  sink?: RenderSink,
  slipReference?: string,
  overrides?: RenderOverrides,
): Promise<GenerateDocumentResponse> {
  const { templateId, html: rawHtml, payload = {}, options = {} } = req;
  const userId = uid;

  const outputFormat = options.outputFormat ?? 'pdf';
  const storageMode = options.storageMode ?? 'persist';
  const generationId = randomUUID();
  const startMs = Date.now();

  let htmlToRender: string;
  let resolvedVersion: number | undefined;
  let templateName = 'document';

  if (templateId) {
    // — Template mode —
    const db = getFirestore();
    const templateSnap = await db.collection(TemplateCollection).doc(templateId).get();
    if (!templateSnap.exists) {
      throw new HttpsError('not-found', `Template ${templateId} not found`);
    }
    const tmpl = templateSnap.data() as TemplateModel;

    if (tmpl.status === 'archived') {
      throw new HttpsError('failed-precondition', 'Template is archived', { reason: 'template-archived' });
    }
    if (!tmpl.currentVersion && tmpl.status !== 'draft') {
      throw new HttpsError('failed-precondition', 'Template has no published version', { reason: 'template-unpublished' });
    }

    resolvedVersion = req.templateVersion ?? tmpl.currentVersion;
    templateName = tmpl.name;

    if (resolvedVersion === undefined || resolvedVersion === 0) {
      throw new HttpsError('failed-precondition', 'Template has no published version', { reason: 'template-unpublished' });
    }

    const versionSnap = await db
      .collection(TemplateCollection)
      .doc(templateId)
      .collection(TemplateVersionSubcollection)
      .doc(String(resolvedVersion))
      .get();

    if (!versionSnap.exists) {
      throw new HttpsError('not-found', `Template version ${resolvedVersion} not found`);
    }
    const version = versionSnap.data() as TemplateVersionModel;

    // Resolve asset signed URLs and register assetUrl helper per-request
    const assetUrls = await resolveAssetUrls(version.assets ?? []);
    const { default: Handlebars } = await import('handlebars');
    await ensureHelpers();
    Handlebars.registerHelper('assetUrl', (key: string) => assetUrls[key] ?? '');

    // Register partials before compiling (compile may reference them)
    for (const [name, content] of Object.entries(version.partials ?? {})) {
      Handlebars.registerPartial(name, content);
    }

    // Resolve the payee org once; exposed to the template as {{payee.*}} and
    // used to build the QR slip. tmpl.payeeOrgId lets a template name a specific
    // org (e.g. a sub-entity); empty falls back to the tenant's default org.
    // A server-side override (person payee) skips the org lookup.
    const payee = overrides?.payee ?? await resolvePayee(db, tenantId, tmpl.payeeOrgId);

    // Compile template (cached)
    const cacheKey = `${templateId}@${resolvedVersion}`;
    const compiled = await compileTemplate(cacheKey, version.html, version.css);

    htmlToRender = compiled({ ...payload, payee });

    // Append the QR payment slip as a second page (PDF output only). With payload.invoiceKey the
    // slip carries that invoice's QR reference on the QR-IBAN (spec 1.2 §3.3); else NON as before.
    const attachQrSlip = overrides?.attachQrSlip ?? tmpl.attachQrSlip;
    if (attachQrSlip && outputFormat === 'pdf') {
      // slipReference is a server-side override (the draft preview's placeholder); it is not part of
      // the request, so a generateDocument caller cannot put an arbitrary reference on a slip.
      const reference = slipReference ?? await readInvoiceReference(db, tenantId, payload['invoiceKey']);
      let selected;
      try {
        selected = selectSlipAccount(payee, reference);
      } catch (e) {
        const code = e instanceof SlipAccountError ? e.code : 'no-iban';
        throw new HttpsError('failed-precondition', code === 'no-iban'
          ? 'No payee IBAN configured for organisation'
          : 'Payee has only a QR-IBAN; this document has no QR reference',
          { reason: code === 'no-iban' ? 'no-payee-iban' : 'qr-iban-needs-reference' });
      }
      const slipData = buildQrSlipData(payee, payload, overrides?.qrSlipWithAmount ?? !!tmpl.qrSlipWithAmount, selected);
      htmlToRender += buildQrSlipPageHtml(await renderQrSlipSvg(slipData));
    }
  } else {
    // — Raw HTML mode —
    htmlToRender = await sanitizeHtml(rawHtml!);
  }

  // Generate output
  const ext = outputFormat;
  const filename = options.filename ?? `${templateName}-${Date.now()}.${ext}`;
  const tempPath = path.join(os.tmpdir(), `${generationId}.${ext}`);

  try {
    overrides?.onPhase?.('launch');
    if (outputFormat === 'pdf') {
      const browser = await getBrowser();
      const page = await browser.newPage();
      try {
        if (overrides?.renderTimeoutMs) page.setDefaultTimeout(overrides.renderTimeoutMs);
        if (!templateId) {
          // Raw-HTML mode renders untrusted admin HTML. Block ALL external network
          // so any url() in CSS / <img> / <style> cannot exfiltrate data or SSRF
          // the function's network; only inline data: URIs are allowed (M-4).
          // Template/asset mode keeps network on for its server-signed asset URLs.
          await page.setRequestInterception(true);
          page.on('request', (req) => {
            if (req.url().startsWith('data:')) req.continue();
            else req.abort();
          });
        }
        overrides?.onPhase?.('render');
        await page.setContent(htmlToRender, { waitUntil: 'networkidle0' });
        await page.pdf({
          path: tempPath,
          format: (options.format ?? 'A4') as 'A4' | 'A5' | 'Letter',
          landscape: options.orientation === 'landscape',
          printBackground: true,
          margin: options.margin ?? { top: '15mm', bottom: '15mm', left: '15mm', right: '15mm' },
        });
        // preview aid only: an ephemeral template render may outline the envelope window
        const guide = toAddressGuideSide(options.addressGuide);
        if (guide && templateId && storageMode === 'ephemeral') {
          fs.writeFileSync(tempPath, await drawAddressGuide(fs.readFileSync(tempPath), guide));
        }
      } finally {
        await page.close();
      }
    } else if (outputFormat === 'docx') {
      // @ts-expect-error html-to-docx lacks type declarations
      const { default: HtmlToDocx } = await import('html-to-docx');
      overrides?.onPhase?.('render');
      const docxBuffer = await HtmlToDocx(htmlToRender, undefined, {
        table: { row: { cantSplit: true } },
        footer: true,
        pageNumber: true,
      });
      fs.writeFileSync(tempPath, docxBuffer);
    } else {
      overrides?.onPhase?.('render');
      fs.writeFileSync(tempPath, htmlToRender, 'utf8');
    }

    overrides?.onPhase?.('upload');
    const sizeBytes = fs.statSync(tempPath).size;
    const storagePath = sink?.path ?? (storageMode === 'persist'
      ? `generated-docs/${tenantId}/${userId}/${generationId}.${ext}`
      : `generated-docs-ephemeral/${tenantId}/${generationId}.${ext}`);

    const bucket = sink?.bucket ?? getStorage().bucket();
    const mimeTypes: Record<string, string> = {
      pdf: 'application/pdf',
      docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      html: 'text/html',
    };
    await bucket.upload(tempPath, {
      destination: storagePath,
      metadata: { contentType: mimeTypes[outputFormat] },
    });

    const signedUrl = sink
      ? ''
      : (await bucket.file(storagePath).getSignedUrl({
          action: 'read',
          expires: Date.now() + 3600_000, // 1 hour
        }))[0];

    const durationMs = Date.now() - startMs;
    const generatedAt = new Date().toISOString();

    // Write audit entry (skip for ephemeral and for an in-process sink)
    if (storageMode === 'persist' && !sink) {
      const audit: Partial<DocGenerationModel> = {
        okey: generationId,
        tenants: [tenantId],
        userId,
        templateId: templateId ?? '',
        templateVersion: resolvedVersion ?? 0,
        outputFormat,
        status: 'success',
        storagePath,
        filename,
        sizeBytes,
        durationMs,
        entityType: options.metadata?.entityType ?? '',
        entityId: options.metadata?.entityId ?? '',
        createdAt: generatedAt,
      };
      await getFirestore().collection(DocGenerationCollection).doc(generationId).set(audit);
    }

    logger.info('generateDocument: success', { generationId, durationMs, outputFormat, sizeBytes });

    return {
      url: signedUrl,
      storagePath,
      filename,
      sizeBytes,
      outputFormat,
      generatedAt,
      templateVersion: resolvedVersion,
      generationId,
    };

  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error('generateDocument: failed', { generationId, message });

    if (storageMode === 'persist' && !sink) {
      await getFirestore().collection(DocGenerationCollection).doc(generationId).set({
        okey: generationId,
        tenants: [tenantId],
        userId,
        templateId: templateId ?? '',
        outputFormat,
        status: 'failed',
        errorMessage: message,
        durationMs: Date.now() - startMs,
        createdAt: new Date().toISOString(),
      }).catch(() => undefined);
    }

    if (err instanceof HttpsError) throw err;
    throw new HttpsError('internal', message);
  } finally {
    fs.rmSync(tempPath, { force: true });
  }
}
