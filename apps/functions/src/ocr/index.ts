import type { StorageEvent } from 'firebase-functions/v2/storage';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { CallableRequest, HttpsError } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import * as admin from 'firebase-admin';
import * as fs from 'fs/promises';
import * as path from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';

import { checkAppCheckToken, checkAuthentication } from '@okr/shared-util-functions';
import { parseOcrPath } from './ocr-path.util';
import { toCents, invoiceReviewTitle, ocrResultId, matchRule, resolveDebitAccount, type OcrRuleLite } from './ocr-extract.util';
import { mayUseAi, uploaderOf } from '../_gemini';
import { geminiExtract } from './gemini-extract';
import { keepsPriorResult, qrToRawExtraction, skipMismatchCheck, WITHOUT_AI_BOOKING_NOTE } from './qr-fallback.util';
import { decodeQrBill } from './qr-bill-decode';
import { qrFieldsOf, pickVatCodeKey, type VatCodeLite } from './bill-scan.util';
import { sanitizeCreditor } from './creditor.util';
import { costCenterKeyForLine, loadCostCenterContext } from '../cost-center/cost-center-context';
import { resolveTreasurer } from './resolve-treasurer';
import { ocrFailureNotes, ocrFailureTaskId, type OcrFailureTrigger } from './ocr-failure.util';
import { emitEvent } from '../workflow/emit';
import { SYSTEM_AUTHOR } from '../workflow/activity';
import { getTodayStr, DateFormat } from '@okr/shared-util-core';

import { onSecureCall } from '../_shared/secure-call';
const REGION = 'europe-west6';
export const geminiApiKey = defineSecret('GEMINI_API_KEY');

// Collection names (inlined to keep the function bundle self-contained — same convention as task/index.ts).
const OCR_RESULT_COLLECTION = 'ocr-results';
const DOCS_COLLECTION = 'docs';
const ACCOUNTS_COLLECTION = 'accounts';
const OCR_RULE_COLLECTION = 'ocr-rules';
const ACCOUNTING_CONFIG_COLLECTION = 'accounting-configs';
const BOOKING_COLLECTION = 'bookings';
const BOOKING_LINE_COLLECTION = 'booking-lines';
const TASK_COLLECTION = 'tasks';
const USERS_COLLECTION = 'users';
const EXPENSE_COLLECTION = 'expenses';
const VAT_CODE_COLLECTION = 'vat-codes';

/**
 * One OCR failure, recorded and announced.
 *
 * The flag is a DIRECT write, not a workflow consequence: a tenant that archives the rule must
 * still see the failure on the expense. The expense stays 'processing' — an OCR failure is the
 * `ocrError` flag, not a status. The emit is best-effort by construction —
 * runWorkflow never throws — so it cannot fail the OCR pipeline that produced it.
 */
async function reportExpenseOcrFailure(
  tenantId: string, expenseKey: string, message: string, storagePath: string, trigger: OcrFailureTrigger,
): Promise<void> {
  if (!expenseKey) return;
  const db = getFirestore();
  const expenseRef = db.collection(EXPENSE_COLLECTION).doc(expenseKey);
  const snap = await expenseRef.get();
  if (!snap.exists) return;
  const expense = snap.data()!;
  await expenseRef.set({
    ocrError: message.slice(0, 500),
    ocrErrorAt: getTodayStr(DateFormat.StoreDateTime),
  }, { merge: true });
  await emitEvent('expense.ocrFailed', tenantId, `expense.${expenseKey}`, {
    personKey: (expense['personKey'] as string) ?? '',
    subjectName: (expense['userName'] as string) ?? '',
    params: {
      error: message.slice(0, 500),
      storagePath,
      // cents → CHF at the emit site: the workflow engine's translate() only substitutes
      // {k} and cannot format, so a raw cents value shows up verbatim in the task name.
      amount: (Number(expense['amountTotal'] ?? 0) / 100).toFixed(2),
      currency: (expense['currency'] as string) ?? 'CHF',
      // the engine puts params.notes into the task notes (engine.ts runStep 'openTask')
      notes: `${message}\nOCR-Beleg: ${storagePath}`,
    },
  });
  await notifyAdminsOfOcrFailure(tenantId, expenseKey, expense, message, storagePath, trigger);
}

/**
 * The upload succeeded; an OCR failure is an operator problem (provider credits, quota,
 * configuration), so the submitter is not told — the tenant admins are, with the raw error and the
 * trigger. One task per (receipt, admin) under a deterministic id, so a redelivered event does not
 * duplicate it. A direct write, not a workflow rule: the engine's open-task dedup on
 * (relatedKey, assignee) would swallow it whenever the admin also holds the `expense.created` task.
 * Best effort: it must never fail the OCR pipeline.
 */
async function notifyAdminsOfOcrFailure(
  tenantId: string, expenseKey: string, expense: FirebaseFirestore.DocumentData,
  message: string, storagePath: string, trigger: OcrFailureTrigger,
): Promise<void> {
  try {
    const db = getFirestore();
    const adminSnap = await db.collection(USERS_COLLECTION)
      .where('tenants', 'array-contains', tenantId)
      .where('roles.admin', '==', true)
      .get();
    const admins = adminSnap.docs.map(d => d.data()).filter(u => !!u['personKey']);
    if (admins.length === 0) {
      logger.warn(`notifyAdminsOfOcrFailure: tenant ${tenantId} has no admin — OCR failure of ${expenseKey} not announced`);
      return;
    }
    const notes = ocrFailureNotes({
      trigger, message: message.slice(0, 2000), storagePath, expenseKey,
      submitterName: (expense['userName'] as string) ?? '',
      amount: (Number(expense['amountTotal'] ?? 0) / 100).toFixed(2),
      currency: (expense['currency'] as string) ?? 'CHF',
    });
    const fileName = storagePath.split('/').pop() ?? storagePath;
    await Promise.all(admins.map(u => {
      const key = u['personKey'] as string;
      const name1 = (u['firstName'] as string) ?? '';
      const name2 = (u['lastName'] as string) ?? '';
      return db.collection(TASK_COLLECTION).doc(ocrFailureTaskId(storagePath, key)).set({
        tenants: [tenantId], isArchived: false,
        name: `OCR-Fehler bei Spesen: ${fileName}`.slice(0, 200), index: '', tags: '',
        notes,
        author: SYSTEM_AUTHOR,
        assignee: { key, name1, name2, modelType: 'person', type: '', subType: '', label: `${name1} ${name2}`.trim() },
        state: 'initial',
        dueDate: '', completionDate: '',
        priority: 'high', importance: 'medium',
        calendars: [], rank: '',
        // Deliberately NOT linkKey/relatedKey 'expense.<key>': onTaskDocWritten would then mark the
        // expense done when the admin closes this task. The expense is reachable via links[].
        relatedModelType: '', relatedKey: '', linkModelType: '', linkKey: '',
        links: [{ key: `expense.${expenseKey}`, label: 'Spesen' }],
      });
    }));
    logger.info(`notifyAdminsOfOcrFailure: ${admins.length} admin task(s) for ${storagePath}`);
  } catch (err) {
    logger.warn(`notifyAdminsOfOcrFailure: failed for ${expenseKey}`, err);
  }
}

/** Resolve an account NUMBER (id) to its account doc key for the tenant, or '' if not found. */
async function accountKeyById(accountingTenantId: string, accountId: string): Promise<string> {
  if (!accountId) return '';
  const db = getFirestore();
  const snap = await db.collection(ACCOUNTS_COLLECTION)
    .where('accountingTenantId', '==', accountingTenantId)
    .where('id', '==', accountId)
    .limit(1).get();
  return snap.empty ? '' : snap.docs[0].id;
}

/** Build a compact "id name" chart-of-accounts list of leaf accounts for the LLM account hint. */
async function loadLeafAccountList(accountingTenantId: string): Promise<string> {
  const db = getFirestore();
  const snap = await db.collection(ACCOUNTS_COLLECTION)
    .where('accountingTenantId', '==', accountingTenantId)
    .where('type', '==', 'leaf')
    .get();
  return snap.docs
    .map(d => `${d.data()['id']} ${d.data()['name'] ?? ''}`.trim())
    .join('\n')
    .slice(0, 8000); // hard cap so the prompt stays small
}

/** Create a DocumentModel voucher for the uploaded file; returns its key. */
async function createVoucher(
  tenantId: string, objectName: string, bucketName: string, mimeType: string,
  size: number, downloadToken: string,
): Promise<string> {
  const db = getFirestore();
  const url = downloadToken
    ? `https://firebasestorage.googleapis.com/v0/b/${bucketName}/o/${encodeURIComponent(objectName)}?alt=media&token=${downloadToken}`
    : '';
  const ref = db.collection(DOCS_COLLECTION).doc();
  await ref.set({
    tenants: [tenantId],
    isArchived: false,
    fullPath: objectName,
    url,
    mimeType,
    size,
    type: 'finance',
    source: 'storage',
    description: path.basename(objectName),
    // Write a COMPLETE DocumentModel: without these, a group-view Files segment
    // (listId 'f:<key>') iterates all docs and crashes on `folderKeys.includes()`.
    folderKeys: [],
    // Same shape as extractTagsFromStoragePath (@okr/content-document-util): the subject tag only, no
    // tenant tag. Every OCR voucher is a finance document (see `type` above), so it is '@tag.finance'
    // rather than the path's '@tag.ocr' segment.
    tags: '@tag.finance',
    index: '',
  });
  return ref.id;
}

/** The file and its base64 copy are held in memory (1 GiB), so OCR reads less than the 100 MB upload cap of storage.rules. */
const MAX_OCR_BYTES = 25 * 1024 * 1024;

/**
 * Extract ONE receipt file: download → Gemini → write the ocr-results doc (status 'extracted'),
 * or on failure write status 'failed' + open a treasurer task (and, for expense usage, latch its
 * taskKey onto the expense). No idempotency guard here — callers (the `ocr` handler of `onStorageFinalized` / redoExpenseOcr)
 * decide whether to (re)run. Shared by the storage trigger and the treasurer redo callable.
 */
async function extractReceipt(opts: {
  objectName: string; bucketName: string; contentType: string; size: number;
  downloadToken: string; generation: string; apiKey: string; uploadedBy: string | undefined;
}): Promise<void> {
  const { objectName, bucketName, contentType, size, downloadToken, generation, apiKey, uploadedBy } = opts;
  const parsed = parseOcrPath(objectName);
  if (!parsed) return;
  const { tenantId, ocrUsage, correlationKey } = parsed;
  const db = getFirestore();
  const resultRef = db.collection(OCR_RESULT_COLLECTION).doc(ocrResultId(objectName, generation));
  const tempFilePath = path.join(tmpdir(), `${randomUUID()}-${path.basename(objectName)}`);
  try {
    if (size > MAX_OCR_BYTES) throw new Error(`file is larger than ${MAX_OCR_BYTES} bytes`);
    // Exactly the version whose size was checked, never unpacked past it (a gzip Content-Encoding is set by the uploader).
    await admin.storage().bucket(bucketName).file(objectName, generation ? { generation } : {})
      .download({ destination: tempFilePath, decompress: false });
    const accountingTenantId = tenantId;
    const accountList = ocrUsage === 'paper' ? '' : await loadLeafAccountList(accountingTenantId);
    // The QR-bill decode runs beside Gemini; it never throws, so it cannot fail the extraction.
    const [extracted, qrBill] = await Promise.all([
      geminiExtract(tenantId, uploadedBy, apiKey, tempFilePath, contentType, ocrUsage, accountList),
      decodeQrBill(objectName, contentType),
    ]);
    // Gemini blocked or no consent of the uploader: a normal result built from the QR-bill, flagged so the booking goes to a human.
    const withoutAi = extracted === undefined;
    const raw = extracted ?? qrToRawExtraction(qrBill);
    const documentKey = ocrUsage === 'bill'
      ? ''   // a bill's voucher is created by writeBill in finance-documents (spec 1.91 §5)
      : await createVoucher(tenantId, objectName, bucketName, contentType, size, downloadToken);
    await resultRef.set({
      tenants: [tenantId], isArchived: false, index: '', ocrUsage,
      storagePath: objectName, correlationKey, documentKey,
      status: 'extracted',
      vendor: raw.vendor ?? '',
      invoiceDate: (raw.invoiceDate ?? '').replace(/\D/g, '').slice(0, 8),
      grossAmount: toCents(raw.grossAmount),
      currency: raw.currency || 'CHF',
      vatLines: (raw.vatLines ?? []).map(v => ({ rate: v.rate ?? 0, amount: toCents(v.amount) })),
      subject: raw.subject ?? '',
      invoiceNumber: (raw.invoiceNumber ?? '').trim().slice(0, 50),
      dueDate: (raw.dueDate ?? '').replace(/\D/g, '').slice(0, 8),
      confidence: raw.confidence ?? {},
      matchedRuleKey: '', accountKey: '', llmProposedAccountKey: '',
      llmProposedAccountId: raw.llmProposedAccountId ?? '',
      qrBill,
      withoutAi,
      ...sanitizeCreditor(raw),
      bookingKey: '', error: '',
    });
    logger.info(`extractReceipt: wrote result ${resultRef.id} (vendor="${raw.vendor}", qrBill=${qrBill ? 'yes' : 'no'})`);
  } catch (error: unknown) {
    logger.error(`extractReceipt: extraction failed for "${objectName}":`, error);
    await resultRef.set({
      tenants: [tenantId], isArchived: false, index: '', ocrUsage,
      storagePath: objectName, correlationKey, documentKey: '',
      status: 'failed', bookingKey: '',
      creditorIban: '', creditorName: '', creditorAddress: '', reference: '',
      invoiceNumber: '', dueDate: '',
      error: error instanceof Error ? error.message : String(error),
    }, { merge: true });
    if (ocrUsage === 'expense' && correlationKey) {
      await reportExpenseOcrFailure(
        tenantId, correlationKey,
        error instanceof Error ? error.message : String(error),
        objectName, 'extract',
      );
    }
  } finally {
    await fs.unlink(tempFilePath).catch(() => undefined);
  }
}

/**
 * Storage-finalize handler for OCR uploads; fanned out by `onStorageFinalized` (../storage). That trigger
 * carries OCR's options (memory 1GiB, geminiApiKey).
 *
 * 1GiB, not the 256MiB default: the shared bundle alone takes ~135MiB, then the downloaded file
 * (/tmp is memory on Cloud Run), its base64 copy for Gemini and each decoded QR rendering
 * (~14MB at 1600px, ~32MB at 2400px) come on top. A second upload on a warm instance hit
 * 267MiB and died before writing its ocr-results doc (2026-10-08, bill scan).
 */
export async function handleOcrFileFinalized(event: StorageEvent): Promise<void> {
  const objectName = event.data.name;
  const bucketName = event.data.bucket;
  const contentType = event.data.contentType ?? 'application/octet-stream';
  const generation = String(event.data.generation ?? '');
  const size = Number(event.data.size ?? 0);
  const downloadToken = (event.data.metadata?.['firebaseStorageDownloadTokens'] ?? '').split(',')[0] ?? '';

  const parsed = parseOcrPath(objectName);
  if (!parsed) return; // not an OCR path — ignore silently

  const resultId = ocrResultId(objectName, generation);
  const db = getFirestore();
  const existing = await db.collection(OCR_RESULT_COLLECTION).doc(resultId).get();
  if (existing.exists) {
    logger.info(`onOcrFileFinalized: result ${resultId} already exists — skip`);
    return;
  }

  logger.info(`onOcrFileFinalized: "${objectName}" usage=${parsed.ocrUsage}`);
  await extractReceipt({
    objectName, bucketName, contentType, size, downloadToken, generation, apiKey: geminiApiKey.value(),
    uploadedBy: uploaderOf(event.data.metadata),
  });
}

interface OcrResultDoc {
  ocrUsage: string;
  status: string;
  storagePath: string;
  correlationKey: string;
  documentKey: string;
  vendor: string;
  invoiceDate: string;
  grossAmount: number;
  currency: string;
  subject: string;
  llmProposedAccountId?: string;
  qrBill?: string;
  withoutAi?: boolean;
  vatLines?: { rate: number; amount: number }[];
  bookingKey: string;
  taskKey?: string;
  tenants: string[];
}

export const onOcrResultWritten = onDocumentWritten(
  { document: `${OCR_RESULT_COLLECTION}/{resultId}`, region: REGION },
  async (event) => {
    const after = event.data?.after?.data() as OcrResultDoc | undefined;
    if (!after) return; // delete

    // Only act on a freshly extracted result that has no booking yet, for a finance usage.
    if (after.status !== 'extracted' || after.bookingKey) return;
    if (after.ocrUsage !== 'expense' && after.ocrUsage !== 'invoice' && after.ocrUsage !== 'bill') {
      // paper (or anything non-finance): mark processed, nothing else.
      if (after.ocrUsage === 'paper') {
        await event.data!.after!.ref.set({ status: 'processed' }, { merge: true });
      }
      return;
    }

    const tenantId = after.tenants?.[0];
    if (!tenantId) return;
    const accountingTenantId = tenantId;
    const db = getFirestore();
    const resultRef = event.data!.after!.ref;

    if (after.ocrUsage === 'bill') {
      await handleBillScanResult(tenantId, after, resultRef);
      return;
    }

    // Guard: accounting must be configured and native (external backends own their ledger).
    const cfgSnap = await db.collection(ACCOUNTING_CONFIG_COLLECTION).doc(accountingTenantId).get();
    const cfg = cfgSnap.data();
    if (!cfg) {
      await resultRef.set({ status: 'failed', error: 'no accounting-config' }, { merge: true });
      if (after.ocrUsage === 'expense' && after.correlationKey) {
        await reportExpenseOcrFailure(
          tenantId, after.correlationKey,
          'Die Buchhaltung ist für diesen Mandanten noch nicht konfiguriert.',
          after.storagePath, 'no-accounting-config',
        );
      } else {
        await createReviewTask(tenantId, cfg?.['reviewAssigneePersonKey'] ?? '', 'OCR: keine Buchhaltungs-Konfiguration', after);
      }
      return;
    }
    if ((cfg['accountingBackend'] ?? 'native') !== 'native') {
      // External backend owns the ledger — no local booking, but the treasurer must still be
      // notified to book the receipt in the external system (e.g. Bexio). See §11 "External backends".
      await handleExternalBackendResult(tenantId, cfg, after, resultRef);
      return;
    }

    // Expense usage: aggregate ALL receipts of one expense into a single forReview booking,
    // keyed deterministically by the expense's own key (idempotent across redeliveries).
    if (after.ocrUsage === 'expense') {
      if (!after.correlationKey) {
        await resultRef.set({ status: 'processed' }, { merge: true });
        return;
      }
      await handleExpenseResult(tenantId, accountingTenantId, cfg, after, resultRef);
      return;
    }

    // ---- invoice: unchanged Round-1 per-file booking (random doc id, amount = OCR grossAmount) ----

    // Resolve the debit account: rule → llm hint → default.
    const rulesSnap = await db.collection(OCR_RULE_COLLECTION).where('tenants', 'array-contains', tenantId).get();
    const rules = rulesSnap.docs.map(d => ({ okey: d.id, ...(d.data() as Record<string, unknown>) })) as unknown as OcrRuleLite[];

    const rule = matchRule(rules, after.ocrUsage, after.vendor);
    const llmAccountKey = await accountKeyById(accountingTenantId, after.llmProposedAccountId ?? '');
    const defaultDebit = cfg['defaultExpenseAccountKey'] ?? '';
    const debitAccountKey = resolveDebitAccount(rule?.accountKey ?? '', llmAccountKey, defaultDebit);
    const creditAccountKey = cfg['employeePayablesAccountKey'] ?? '';
    // Kostenstelle of the debit (P&L) line; the credit line is a balance-sheet account and gets none (spec 1.65 §6.2)
    const ccCtx = await loadCostCenterContext(db, tenantId, accountingTenantId, [debitAccountKey]);
    const debitCostCenterKey = costCenterKeyForLine(ccCtx, debitAccountKey, { rule: rule?.costCenterId ?? '' });

    const amountCents = after.grossAmount ?? 0;
    const currency = after.currency || 'CHF';
    const bookingDate = after.invoiceDate || '';

    // forReview bookings are unnumbered (0); the treasurer's approve/post step assigns the sequence.
    const bookingNo = 0;

    // Write booking header + two lines atomically.
    const bookingRef = db.collection(BOOKING_COLLECTION).doc();
    const debitRef = db.collection(BOOKING_LINE_COLLECTION).doc();
    const creditRef = db.collection(BOOKING_LINE_COLLECTION).doc();
    const batch = db.batch();
    batch.set(bookingRef, {
      tenants: [tenantId], isArchived: false,
      title: (after.subject || after.vendor || 'OCR-Buchung').slice(0, 200),
      date: bookingDate, bookingNo,
      periodKey: '', documentKey: after.documentKey,
      status: 'forReview', accountingTenantId,
      notes: after.withoutAi ? WITHOUT_AI_BOOKING_NOTE : '',
      counterparty: after.vendor ? { key: '', name1: '', name2: after.vendor, modelType: 'org', type: '', subType: '', label: after.vendor } : null,
    });
    batch.set(debitRef, {
      tenants: [tenantId], isArchived: false,
      bookingKey: bookingRef.id, accountKey: debitAccountKey,
      ...(debitCostCenterKey ? { costCenterKey: debitCostCenterKey } : {}),
      debitAmount: { amount: amountCents, currency, periodicity: 'one-time' },
      accountingTenantId,
    });
    batch.set(creditRef, {
      tenants: [tenantId], isArchived: false,
      bookingKey: bookingRef.id, accountKey: creditAccountKey,
      creditAmount: { amount: amountCents, currency, periodicity: 'one-time' },
      accountingTenantId,
    });
    await batch.commit();

    // Latch: write resolution back + mark processed (idempotency — re-delivery sees bookingKey set).
    await resultRef.set({
      status: 'processed',
      matchedRuleKey: rule?.okey ?? '',
      accountKey: debitAccountKey,
      llmProposedAccountKey: llmAccountKey,
      bookingKey: bookingRef.id,
    }, { merge: true });

    // Open a review task for the treasurer (the `notify` handler of `onTaskDocWritten` sends the FCM push).
    // Deliberately AFTER the latch above: if task creation throws, the result is already marked
    // processed, so a redelivery cannot create a second booking. taskKey is latched separately.
    const taskKey = await createReviewTask(tenantId, cfg['reviewAssigneePersonKey'] ?? '',
      invoiceReviewTitle(after.vendor, after.storagePath, amountCents, currency), after);
    // Latch the task onto the result so `reviewBooking` can close it from the booking (invoice usage
    // has no expense doc to hang it on — see 2026-08-01-booking-review-ui-design.md §3).
    if (taskKey) await resultRef.set({ taskKey }, { merge: true });

    logger.info(`onOcrResultWritten: booking ${bookingRef.id} forReview (rule=${rule?.okey ?? 'none'})`);
  },
);

/** Usage 'bill' (spec 1.91 §4.2): resolve account, VAT, cost centre and the QR fields — never a booking or a task. */
async function handleBillScanResult(tenantId: string, after: OcrResultDoc, resultRef: FirebaseFirestore.DocumentReference): Promise<void> {
  try {
    await resolveBillScanResult(tenantId, after, resultRef);
  } catch (error) {
    // Stage ② failed: mark the result failed so the waiting client stops polling instead of timing out.
    const message = error instanceof Error ? error.message : String(error);
    logger.error(`handleBillScanResult: resolving result ${resultRef.id} failed:`, error);
    await resultRef.set({ status: 'failed', error: message }, { merge: true });
  }
}

/** Stage ② of a bill scan: rule, account, VAT code, cost center and the parsed QR-bill onto the result (spec 1.91). */
async function resolveBillScanResult(tenantId: string, after: OcrResultDoc, resultRef: FirebaseFirestore.DocumentReference): Promise<void> {
  const db = getFirestore();
  const accountingTenantId = tenantId;
  const cfg = (await db.collection(ACCOUNTING_CONFIG_COLLECTION).doc(accountingTenantId).get()).data() ?? {};
  const rulesSnap = await db.collection(OCR_RULE_COLLECTION).where('tenants', 'array-contains', tenantId).get();
  const rules = rulesSnap.docs.map(d => ({ okey: d.id, ...(d.data() as Record<string, unknown>) })) as unknown as OcrRuleLite[];
  const qr = qrFieldsOf(after.qrBill ?? '');
  const rule = matchRule(rules, 'bill', qr.qrCreditorName || after.vendor);
  const llmAccountKey = await accountKeyById(accountingTenantId, after.llmProposedAccountId ?? '');
  const accountKey = resolveDebitAccount(rule?.accountKey ?? '', llmAccountKey, cfg['defaultExpenseAccountKey'] ?? '');
  const vatSnap = await db.collection(VAT_CODE_COLLECTION)
    .where('tenants', 'array-contains', tenantId).where('accountingTenantId', '==', accountingTenantId).get();
  const codes = vatSnap.docs.map(d => ({ okey: d.id, ...(d.data() as Record<string, unknown>) })) as unknown as VatCodeLite[];
  await resultRef.set({
    status: 'processed',
    matchedRuleKey: rule?.okey ?? '', accountKey, llmProposedAccountKey: llmAccountKey,
    vatCodeKey: pickVatCodeKey(rule?.vatCode ?? '', after.vatLines ?? [], codes, after.invoiceDate || getTodayStr(DateFormat.StoreDate)),
    costCenterKey: rule?.costCenterId ?? '',
    ...qr,
  }, { merge: true });
}

/**
 * The Gegenpartei of an expense booking. A 'member' expense owes the member (a treasurer entered a
 * receipt that reached them by email or post), so the member is named, not the shop on the receipt.
 * Otherwise the OCR vendor, as before.
 */
async function expenseCounterparty(
  db: FirebaseFirestore.Firestore, expense: FirebaseFirestore.DocumentData, vendor: string | undefined,
): Promise<Record<string, string> | null> {
  const payeeKey = (expense['payeeKey'] as string | undefined) ?? '';
  if (expense['transferTo'] === 'member' && payeeKey) {
    const person = (await db.collection('persons').doc(payeeKey).get()).data();
    const name1 = (person?.['firstName'] as string | undefined) ?? '';
    const name2 = (person?.['lastName'] as string | undefined) ?? ((expense['payeeName'] as string | undefined) ?? '');
    return { key: payeeKey, name1, name2, modelType: 'person', type: (person?.['gender'] as string | undefined) ?? '', subType: '', label: '' };
  }
  return vendor ? { key: '', name1: '', name2: vendor, modelType: 'org', type: '', subType: '', label: vendor } : null;
}

/**
 * Expense usage: aggregate all receipts belonging to one expense into exactly ONE forReview
 * booking, keyed deterministically by the expense's own key so redelivery of any receipt's
 * OCR result is idempotent (the transaction below sees the booking already exists and skips
 * re-creating it). The booking is posted at the user's ENTERED amount (expense.amountTotal),
 * not the OCR-extracted amount — the two are only compared for a best-effort mismatch warning.
 */
async function handleExpenseResult(
  tenantId: string,
  accountingTenantId: string,
  cfg: FirebaseFirestore.DocumentData,
  after: OcrResultDoc,
  resultRef: FirebaseFirestore.DocumentReference,
): Promise<void> {
  const db = getFirestore();
  const correlationKey = after.correlationKey;

  const expenseRef = db.collection(EXPENSE_COLLECTION).doc(correlationKey);
  const expenseSnap = await expenseRef.get();
  const expense = expenseSnap.data();
  // deleted meanwhile: by its author, or by a submit whose later receipt could not be uploaded
  if (!expense || expense['isArchived'] === true) {
    await resultRef.set({ status: 'processed' }, { merge: true });
    return;
  }

  // Resolve the debit account: rule → llm hint → default (reads only — must happen before the transaction).
  const rulesSnap = await db.collection(OCR_RULE_COLLECTION).where('tenants', 'array-contains', tenantId).get();
  const rules = rulesSnap.docs.map(d => ({ okey: d.id, ...(d.data() as Record<string, unknown>) })) as unknown as OcrRuleLite[];
  const rule = matchRule(rules, after.ocrUsage, after.vendor);
  const llmAccountKey = await accountKeyById(accountingTenantId, after.llmProposedAccountId ?? '');
  const debitAccountKey = resolveDebitAccount(rule?.accountKey ?? '', llmAccountKey, cfg['defaultExpenseAccountKey'] ?? '');
  const creditAccountKey = cfg['employeePayablesAccountKey'] ?? '';
  // read before the transaction (spec 1.65 §6.2)
  const ccCtx = await loadCostCenterContext(db, tenantId, accountingTenantId, [debitAccountKey]);
  const debitCostCenterKey = costCenterKeyForLine(ccCtx, debitAccountKey, {
    source: (expense['costCenterId'] as string | undefined) ?? '', rule: rule?.costCenterId ?? '',
  });

  const amountCents = expense['amountTotal'] ?? 0;
  const currency = expense['currency'] || after.currency || 'CHF';
  const counterparty = await expenseCounterparty(db, expense, after.vendor);

  // Guard: booking must have a positive amount and both accounts resolved — else route to a human.
  if (amountCents <= 0 || !debitAccountKey || !creditAccountKey) {
    await resultRef.set({
      status: 'failed',
      error: 'Beleg konnte nicht automatisch verarbeitet werden — bitte manuell erfassen.',
    }, { merge: true });
    await reportExpenseOcrFailure(
      tenantId, correlationKey,
      'Beleg konnte nicht automatisch verarbeitet werden — bitte manuell erfassen.',
      after.storagePath, 'unresolved-booking',
    );
    return;
  }

  // Deterministic ids (= expenseKey) make redelivery of any receipt idempotent: the transaction
  // below always targets the SAME booking/lines, so a second (or Nth) receipt for the same
  // expense just attaches its amount-mismatch check, never a second booking.
  const bookingRef = db.collection(BOOKING_COLLECTION).doc(correlationKey);
  const debitRef = db.collection(BOOKING_LINE_COLLECTION).doc(`${correlationKey}-d`);
  const creditRef = db.collection(BOOKING_LINE_COLLECTION).doc(`${correlationKey}-c`);

  const created = await db.runTransaction(async (tx) => {
    // All reads before any write — required by Firestore transactions.
    const bookingSnap = await tx.get(bookingRef);
    if (bookingSnap.exists) {
      // a later receipt of the same expense may be the one read without Gemini; never overwrite a person's note
      const existing = bookingSnap.data();
      if (after.withoutAi && existing?.['status'] === 'forReview' && !existing?.['notes']) {
        tx.update(bookingRef, { notes: WITHOUT_AI_BOOKING_NOTE });
      }
      return false;
    }

    tx.set(bookingRef, {
      tenants: [tenantId], isArchived: false,
      title: (expense['abstract'] || after.vendor || 'OCR-Beleg').slice(0, 200),
      date: after.invoiceDate || '',
      bookingNo: 0, // forReview bookings are unnumbered; the treasurer's approve/post step assigns the sequence.
      periodKey: '', documentKey: after.documentKey,
      status: 'forReview', accountingTenantId,
      counterparty,
      notes: after.withoutAi ? WITHOUT_AI_BOOKING_NOTE : '',
    });
    tx.set(debitRef, {
      tenants: [tenantId], isArchived: false,
      bookingKey: correlationKey, accountKey: debitAccountKey,
      ...(debitCostCenterKey ? { costCenterKey: debitCostCenterKey } : {}),
      debitAmount: { amount: amountCents, currency, periodicity: 'one-time' },
      accountingTenantId,
    });
    tx.set(creditRef, {
      tenants: [tenantId], isArchived: false,
      bookingKey: correlationKey, accountKey: creditAccountKey,
      creditAmount: { amount: amountCents, currency, periodicity: 'one-time' },
      accountingTenantId,
    });
    tx.set(expenseRef, { bookingKey: correlationKey }, { merge: true });   // stays 'processing' until reviewed
    return true;
  });

  // The review task is a workflow consequence now (spec 2026-09-02 §3.2): the engine dedups on
  // (relatedKey, assignee), which is what the `created` guard used to do by hand.
  if (created) {
    await emitEvent('expense.validated', tenantId, `expense.${correlationKey}`, {
      personKey: (expense['personKey'] as string) ?? '',
      subjectName: (expense['userName'] as string) ?? '',
      params: {
        vendor: after.vendor ?? '',
        // cents → CHF at the emit site (translate() cannot format)
        amount: (amountCents / 100).toFixed(2),
        currency,
        bookingKey: correlationKey,
        notes: `OCR-Beleg: ${after.storagePath}`,
      },
    });
  }
  const taskKey = (expense['taskKey'] as string | undefined) ?? '';

  // Latch: write resolution back + mark processed (idempotency — re-delivery sees bookingKey set).
  await resultRef.set({
    status: 'processed',
    matchedRuleKey: rule?.okey ?? '',
    accountKey: debitAccountKey,
    llmProposedAccountKey: llmAccountKey,
    bookingKey: correlationKey,
    taskKey,
  }, { merge: true });

  logger.info(`onOcrResultWritten: expense booking ${correlationKey} forReview (created=${created}, rule=${rule?.okey ?? 'none'})`);

  // Amount-mismatch warning: once all expected receipts have been extracted, compare their
  // summed OCR gross amount against the user-entered total. Best-effort — never fails the result.
  try {
    // Single-field equality only — auto-indexed, no composite index needed (correlationKey is
    // per-expense so this is already selective). Tenant filtering happens in memory below.
    const resultsSnap = await db.collection(OCR_RESULT_COLLECTION)
      .where('correlationKey', '==', correlationKey)
      .get();
    const relevant = resultsSnap.docs
      .map(d => d.data() as OcrResultDoc)
      .filter(r => r.tenants?.includes(tenantId) && (r.status === 'extracted' || r.status === 'processed'));
    const receiptCount = expense['receiptCount'] ?? 0;
    if (!skipMismatchCheck(relevant) && relevant.length >= receiptCount) {
      const sum = relevant.reduce((s, r) => s + (r.grossAmount ?? 0), 0);
      if (sum !== amountCents) {
        await bookingRef.set({
          notes: `OCR-Summe CHF ${(sum / 100).toFixed(2)} weicht vom erfassten Betrag CHF ${(amountCents / 100).toFixed(2)} ab — bitte prüfen.`,
        }, { merge: true });
      }
    }
  } catch (err) {
    logger.warn(`handleExpenseResult: amount-mismatch check failed for expense ${correlationKey}`, err);
  }
}

/**
 * External accounting backend (e.g. Bexio owns the ledger): we do NOT create a local booking, but the
 * treasurer must still be told to book the receipt in the external system. For `expense` usage this
 * creates no task itself — it emits `expense.pendingExport` and lets the workflow rules decide
 * (spec 2026-09-02 §3.2). Redelivery of a receipt, and every additional receipt of the same expense,
 * re-emits the event; the engine's `hasOpenTask(relatedKey, assignee)` dedup collapses them onto the
 * one open task, which is what the old deterministic-task-id trick did by hand. The expense itself is
 * left at 'processing' — 'pending-export' is an EVENT name, not an ExpenseStatus.
 * Other usages (invoice/paper) just store the extraction. The full Bexio integration (document upload +
 * prepared payment) is a separate spec — see 2026-07-21-ocr-cloud-function-design.md §11.
 */
async function handleExternalBackendResult(
  tenantId: string,
  cfg: FirebaseFirestore.DocumentData,
  after: OcrResultDoc,
  resultRef: FirebaseFirestore.DocumentReference,
): Promise<void> {
  const db = getFirestore();
  const correlationKey = after.correlationKey;

  // Only expense uploads carry a correlationKey to key the task by; other usages store extraction only.
  if (after.ocrUsage !== 'expense' || !correlationKey) {
    await resultRef.set({ status: 'processed' }, { merge: true });
    return;
  }

  const expenseRef = db.collection(EXPENSE_COLLECTION).doc(correlationKey);
  const expense = (await expenseRef.get()).data();
  const amountCents = expense?.['amountTotal'] ?? after.grossAmount ?? 0;
  const currency = expense?.['currency'] || after.currency || 'CHF';

  await emitEvent('expense.pendingExport', tenantId, `expense.${correlationKey}`, {
    personKey: (expense?.['personKey'] as string) ?? '',
    subjectName: (expense?.['userName'] as string) ?? '',
    params: {
      vendor: after.vendor ?? '',
      // cents → CHF at the emit site (translate() cannot format)
      amount: (Number(amountCents) / 100).toFixed(2),
      currency,
      notes: `Externe Buchhaltung — bitte manuell verbuchen.\nOCR-Beleg: ${after.storagePath}`,
    },
  });
  await resultRef.set({ status: 'processed' }, { merge: true });
  logger.info(`onOcrResultWritten: emitted expense.pendingExport for ${correlationKey}`);
}

/** Create a TaskModel assigned to the treasurer. Returns the new task's doc id, or '' if none created. */
async function createReviewTask(
  tenantId: string, reviewAssigneePersonKey: string, name: string, result: Pick<OcrResultDoc, 'storagePath'>,
  resolvedTreasurer?: { key: string; name1: string; name2: string } | null,
): Promise<string> {
  const db = getFirestore();
  const treasurer = resolvedTreasurer !== undefined ? resolvedTreasurer : await resolveTreasurer(tenantId, reviewAssigneePersonKey);
  if (!treasurer || !treasurer.key) {
    logger.warn(`createReviewTask: no treasurer for tenant ${tenantId} — task not created`);
    return '';
  }
  const ref = db.collection(TASK_COLLECTION).doc();
  await ref.set({
    tenants: [tenantId], isArchived: false,
    name: name.slice(0, 200), index: '', tags: '',
    notes: `OCR-Beleg: ${result.storagePath}`,
    // never null: the tasks rule reads author.key on every update and errors on null, which
    // would lock a non-privileged treasurer out of their own review task
    author: SYSTEM_AUTHOR,
    assignee: { key: treasurer.key, name1: treasurer.name1, name2: treasurer.name2, modelType: 'person', type: '', subType: '', label: `${treasurer.name1} ${treasurer.name2}`.trim() },
    state: 'initial',
    dueDate: '', completionDate: '',
    priority: 'medium', importance: 'medium',
    calendars: [], rank: '',
  });
  return ref.id;
}

/**
 * Treasurer-only: re-run OCR extraction for an expense whose extraction failed (no booking yet).
 * Deletes the expense's existing ocr-results, resets status to 'processing', and re-extracts each
 * receipt via extractReceipt(). A result Gemini read stays when the uploader does not (or no longer) agree to
 * Google AI: it is only handed to the booking step again — the resulting writes drive onOcrResultWritten (booking + task).
 * Refused once the expense is booked (bookingKey set).
 */
export const redoExpenseOcr = onSecureCall('redoExpenseOcr',
  { region: REGION, enforceAppCheck: true, cors: true, secrets: [geminiApiKey] },
  async (request: CallableRequest<{ expenseKey: string }>): Promise<{ reprocessed: number }> => {
    checkAppCheckToken(request as any, 'redoExpenseOcr');
    checkAuthentication(request as any, 'redoExpenseOcr');
    const uid = request.auth!.uid;
    const expenseKey = request.data?.expenseKey;
    if (!expenseKey) throw new HttpsError('invalid-argument', 'expenseKey is required');

    const db = getFirestore();
    const expRef = db.collection(EXPENSE_COLLECTION).doc(expenseKey);
    const expSnap = await expRef.get();
    if (!expSnap.exists) throw new HttpsError('not-found', 'expense not found');
    const expense = expSnap.data()!;
    const tenantId = (expense['tenants'] as string[] | undefined)?.[0] ?? '';

    const userSnap = await db.collection(USERS_COLLECTION).doc(uid).get();
    const user = userSnap.data() ?? {};
    const isMember = (user['tenants'] as string[] | undefined)?.includes(tenantId) ?? false;
    const isPrivileged = user['roles']?.['treasurer'] === true || user['roles']?.['admin'] === true;
    if (!isMember || !isPrivileged) {
      throw new HttpsError('permission-denied', 'treasurer role required');
    }
    if (expense['bookingKey']) {
      throw new HttpsError('failed-precondition', 'expense is already booked — redo not allowed');
    }

    const bucket = admin.storage().bucket();
    const [files] = await bucket.getFiles({ prefix: `tenant/${tenantId}/ocr/expense/${expenseKey}/` });
    const priorResults = await db.collection(OCR_RESULT_COLLECTION).where('correlationKey', '==', expenseKey).get();
    const priorById = new Map(priorResults.docs.map(d => [d.id, d.data() as OcrResultDoc]));
    const receipts = await Promise.all(files.map(async file => {
      const [metadata] = await file.getMetadata();
      // the member's own answer decides, not the treasurer's
      const uploadedBy = uploaderOf(metadata.metadata);
      const resultId = ocrResultId(file.name, String(metadata.generation ?? ''));
      return { file, metadata, uploadedBy, resultId, isKept: keepsPriorResult(priorById.get(resultId), await mayUseAi(uploadedBy)) };
    }));
    const keptIds = new Set(receipts.filter(r => r.isKept).map(r => r.resultId));

    // Delete the other prior ocr-results so extractReceipt re-writes fresh docs. A kept one leaves 'extracted' first,
    // so that setting it below is a change and starts onOcrResultWritten again.
    const batch = db.batch();
    priorResults.docs.forEach(d => keptIds.has(d.id) ? batch.update(d.ref, { status: 'failed', bookingKey: '' }) : batch.delete(d.ref));
    await batch.commit();

    // Clear the previous failure with the status — a stale message next to 'processing' reads
    // as if the retry had already failed.
    await expRef.set({ status: 'processing', ocrError: '', ocrErrorAt: '' }, { merge: true });

    // Re-extract every receipt in the expense's OCR folder.
    let reprocessed = 0;
    for (const { file, metadata, uploadedBy, resultId, isKept } of receipts) {
      if (isKept) {
        await db.collection(OCR_RESULT_COLLECTION).doc(resultId).update({ status: 'extracted', error: '' });
        reprocessed++;
        continue;
      }
      await extractReceipt({
        objectName: file.name,
        bucketName: bucket.name,
        contentType: metadata.contentType ?? 'application/octet-stream',
        size: Number(metadata.size ?? 0),
        downloadToken: (metadata.metadata?.['firebaseStorageDownloadTokens'] as string ?? '').split(',')[0] ?? '',
        generation: String(metadata.generation ?? ''),
        apiKey: geminiApiKey.value(),
        uploadedBy,
      });
      reprocessed++;
    }
    logger.info(`redoExpenseOcr: re-extracted ${reprocessed} receipt(s) for expense ${expenseKey}`);
    return { reprocessed };
  },
);

// Spec 1.91: scheduled reaper for bill scans never saved (24 h).
export { runBillScanReap } from './reap-bill-scans';
