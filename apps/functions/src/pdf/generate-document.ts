// apps/functions/src/pdf/generate-document.ts
import { getFirestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';

import { AccountingConfigCollection } from '@okr/shared-models';

import { getCallerTenantId } from '@okr/shared-util-functions';

import { checkRateLimit } from './rate-limiter';
import { assertBooksShared } from './donor-receipt-auth';
import { assertReceiptTemplateAllowed, assertValidTemplateId, hasAdminRole, receiptBooksOf, resolveRoles } from './resolve-admin';
import { renderDocument } from './render-document';
import {
  assertDocumentRequestMode, buildDrawingPdfJob, checkDrawingPdf, DRAWING_PDF_RENDER_TIMEOUT_MS, withDrawingPdfRateLimit,
} from './drawing-pdf';
import { impersonatorOf, originOf, recordServerExport } from '../security/server-export';
import type { GenerateDocumentRequest, GenerateDocumentResponse } from './render-document';

import { onSecureCall } from '../_shared/secure-call';
export type { GenerateDocumentRequest, GenerateDocumentResponse } from './render-document';

export const generateDocument = onSecureCall<GenerateDocumentRequest, Promise<GenerateDocumentResponse>>('generateDocument',
  {
    region: 'europe-west6',
    enforceAppCheck: true,
    memory: '2GiB',
    timeoutSeconds: 120,
    minInstances: 0, // ~15 calls a month (2026-11): a 5–8 s Puppeteer cold start is cheaper than an always-on 2 GiB instance
    maxInstances: 10,
    concurrency: 1,
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError('unauthenticated', 'Authentication required');
    }

    const { templateId, html: rawHtml, drawingKey, options = {} } = request.data ?? {};

    // exactly one of templateId, html, drawingKey (a client html with a drawingKey stays rejected)
    const mode = assertDocumentRequestMode(request.data ?? {});
    // Before any check that compares the id: Firestore would normalise 'x/' or '/x' to 'x'.
    assertValidTemplateId(templateId);

    const userId = request.auth.uid;
    // The caller's tenant from users/{uid}: no tenantId claim is minted in this project, and the
    // former 'default' fallback resolved the payee to a non-existent org (no IBAN for the QR slip).
    const tenantId = await getCallerTenantId(request as never, 'generateDocument');
    const claims = request.auth.token as unknown as Record<string, unknown>;
    // One read of users/{uid}.roles serves both the admin check and the receipt gate.
    const roles = await resolveRoles(userId);
    const isAdmin: boolean = hasAdminRole(claims, roles);

    // Drawing mode (spec 1.239 §9.3) — before the raw-HTML admin check: the HTML is built here from the stored SVG,
    // never sent by the client. Always ephemeral, A4, PDF. Rate-limited in its own bucket (one per minute, content
    // managers exempt — R21): the slot is taken after the cheap checks and BEFORE any download. Only a failure that
    // cannot come from the drawing gives it back (see refundsDrawingPdfSlot); rendering has a short timeout.
    if (mode === 'drawing') {
      const orientation = options.orientation === 'portrait' || options.orientation === 'landscape' ? options.orientation : undefined;
      const checked = await checkDrawingPdf(drawingKey as string, roles, tenantId);
      return withDrawingPdfRateLimit(userId, roles, isAdmin, async (onPhase) => {
        const job = await buildDrawingPdfJob(checked, tenantId, orientation);
        return renderDocument({
          html: job.html,
          options: {
            outputFormat: 'pdf',
            format: 'A4',
            orientation: job.orientation,
            margin: job.margin,
            filename: job.filename,
            storageMode: 'ephemeral',
          },
        }, userId, tenantId, undefined, undefined, { onPhase, renderTimeoutMs: DRAWING_PDF_RENDER_TIMEOUT_MS });
      });
    }

    // Receipt templates render caller-supplied amounts: forging one is possible for any signed-in
    // user, so they are reserved for ledger readers. Members use getDonorReceipt instead.
    assertReceiptTemplateAllowed(templateId, roles);
    // A ledger reader of another tenant must not render receipts for books not shared with it.
    if (templateId) {
      for (const books of receiptBooksOf(templateId)) {
        const configSnap = await getFirestore().collection(AccountingConfigCollection).doc(books).get();
        assertBooksShared(configSnap.data()?.['tenants'] as string[] | undefined, tenantId);
      }
    }

    // Only admin/contentAdmin may use raw-HTML mode
    if (rawHtml && !isAdmin) {
      throw new HttpsError('permission-denied', 'Raw HTML mode requires admin or contentAdmin role');
    }

    const storageMode = options.storageMode ?? 'persist';

    // Rate limit (skip for ephemeral/preview calls)
    if (storageMode !== 'ephemeral') {
      await checkRateLimit(userId, isAdmin);
    }

    const result = await renderDocument(request.data ?? {}, userId, tenantId);
    if (templateId === 'page-print') {
      await recordServerExport({
        uid: userId, tenantId, kind: 'pdf', feature: 'page', pii: false, rows: 1,
        ...originOf(request.rawRequest), impersonatedBy: impersonatorOf(request.auth.token), functionName: 'generateDocument',
      });
    }
    return result;
  }
);
