// apps/functions/src/pdf/generate-document.ts
import { getFirestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';

import { AccountingConfigCollection } from '@okr/shared-models';

import { getCallerTenantId } from '@okr/shared-util-functions';

import { checkRateLimit } from './rate-limiter';
import { assertBooksShared } from './donor-receipt-auth';
import { assertReceiptTemplateAllowed, assertValidTemplateId, hasAdminRole, receiptBooksOf, resolveRoles } from './resolve-admin';
import { renderDocument } from './render-document';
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

    const { templateId, html: rawHtml, options = {} } = request.data;

    if (!templateId && !rawHtml) {
      throw new HttpsError('invalid-argument', 'Provide either templateId or html');
    }
    if (templateId && rawHtml) {
      throw new HttpsError('invalid-argument', 'Provide either templateId or html, not both');
    }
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
