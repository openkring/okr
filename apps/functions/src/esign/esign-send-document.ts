/// <reference lib="dom" />
import { HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import axios from 'axios';
import { createHash, randomBytes } from 'crypto';
import {
  ALL_ESIGN_SECRETS, REGION,
  getDeepSignAccessToken, getEsignApiBase, downloadFromStorage, newDocumentWebhookToken, getCallerTenants,
  mapDeepSignSignees, assertStoragePathAccess,
} from './shared';
import { EsignCollection, MeetingModelName } from '@okr/shared-models';

import { onSecureCall } from '../_shared/secure-call';
import { privateBucket } from '../_storage/private-bucket';

export interface EsignSendDocumentRequest {
  storagePath: string;
  documentName?: string;
  initiatorAliasName: string;
  comment?: string;
  signatureMode?: 'timestamp' | 'advanced' | 'qualified';
  jurisdiction?: 'zertes' | 'eidas';
  sendMail?: 'all' | 'others' | 'none';
  source: 'user-upload' | 'cf-generated';
  sourceRef?: string;
}

/** Everything a signature run needs, independent of who asked for it. */
export interface StartSignatureRunOptions {
  tenantId: string;
  ownerUserId?: string;              // '' for a system-initiated run
  storagePath: string;
  documentName?: string;
  initiatorAliasName?: string;       // defaults to the system initiator
  comment?: string;
  signatureMode?: 'timestamp' | 'advanced' | 'qualified';
  jurisdiction?: 'zertes' | 'eidas';
  sendMail?: 'all' | 'others' | 'none';
  source?: 'user-upload' | 'cf-generated';
  sourceRef?: string;
  /** the id of the run, when the caller needs to know it beforehand; it starts once */
  esignId?: string;
  /** `storagePath` is a path in the private bucket */
  fromPrivateBucket?: boolean;
  /**
   * The email addresses of the signers. The run starts only when DeepSign found exactly these in the file. A run that
   * fails is removed from DeepSign, and neither its record nor the logs name an address in the error.
   */
  expectedSigners?: string[];
  /** SHA-256 of the file that was checked. Another content is not sent. */
  expectedHash?: string;
  /** asked right before and right after the start; false = nobody wants the run any more */
  mayStart?: () => Promise<boolean>;
}

/**
 * Time limits of the calls to DeepSign for a run with `expectedSigners`, whose caller waits for the answer. They hold for
 * the login too. At worst: login, upload, start, then login, withdraw and delete, 105 seconds in all.
 */
const UPLOAD_TIMEOUT_MS = 30_000;
const CALL_TIMEOUT_MS = 15_000;

export const SIGNATURE_FIELDS_MISSING = 'signature-fields-missing';
/** The stored file is not the one that was checked. */
export const CONTENT_CHANGED = 'contract-changed';
/** The run may have been started. Its record stays `in-progress` and carries this as `errorMessage`. */
export const SEND_UNCLEAR = 'send-unclear';

/** DeepSign found other signers in the file than expected. The order and the spelling in capitals make no difference. */
export function signerMismatch(found: { email?: string }[], expected: string[]): boolean {
  const listOf = (emails: string[]) => JSON.stringify(emails.map((email) => email.trim().toLowerCase()).sort());
  return listOf(found.map(({ email }) => email ?? '')) !== listOf(expected);
}

/** What went wrong, without anything DeepSign says about the signers. */
export function errorTextWithoutNames(err: unknown): string {
  if (axios.isAxiosError(err)) return err.response ? `HTTP ${err.response.status}` : `no answer (${err.code ?? 'unknown'})`;
  if (err instanceof HttpsError) return String((err.details as { reason?: string } | undefined)?.reason ?? err.code);
  return err instanceof Error ? err.name : 'unknown';
}

/** DeepSign itself refused the request. A gateway in front of it, a timeout or a limit does not tell what became of the request. */
function isRefusal(err: unknown): boolean {
  return axios.isAxiosError(err) && !!err.response && err.response.status < 500 && ![408, 429].includes(err.response.status);
}

/** The same request will be refused every time. A login that failed can work again later. */
export function isLastingRefusal(err: unknown): boolean {
  return isRefusal(err) && axios.isAxiosError(err) && ![401, 403].includes(err.response?.status ?? 0);
}

interface CallConfig { headers: { Authorization: string }; timeout: number }

/** What a call with a time limit needs. The login has the same limit. */
export async function deepSignConfig(): Promise<CallConfig> {
  return { headers: { Authorization: `Bearer ${await getDeepSignAccessToken(CALL_TIMEOUT_MS)}` }, timeout: CALL_TIMEOUT_MS };
}

export const documentUrlOf = (documentId: string): string => `${getEsignApiBase()}/documents/${documentId}`;

/** Ends a run, so that nobody signs any more. Rejects unless DeepSign confirms it. */
export async function withdrawFromDeepSign(documentId: string, config?: CallConfig): Promise<true> {
  await axios.put(`${documentUrlOf(documentId)}/withdraw`, {}, config ?? await deepSignConfig());
  return true;
}

/** Deletes a document. It must not be one that was signed: the signed file would be gone too. */
export async function deleteFromDeepSign(documentId: string, config?: CallConfig): Promise<true> {
  await axios.delete(documentUrlOf(documentId), config ?? await deepSignConfig());
  return true;
}

/**
 * Takes a document back at DeepSign, so that nobody signs it. Never throws: the error before it is the one that counts.
 * One that may have been started is deleted only after DeepSign has confirmed that it is withdrawn: it could be signed.
 * @returns whether DeepSign confirmed that nobody can sign it any more
 */
async function removeFromDeepSign(esignId: string, documentId: string, mayBeStarted: boolean): Promise<boolean> {
  const attempt = async <T>(what: string, request: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await request();
    } catch (err) {
      logger.warn(`esignSendDocument: ${what} failed`, { esignId, error: errorTextWithoutNames(err) });
      return undefined;
    }
  };
  const config = await attempt('login', deepSignConfig);
  if (!config) return false;
  if (mayBeStarted && !await attempt('withdraw', () => withdrawFromDeepSign(documentId, config))) return false;
  const isDeleted = !!await attempt('delete', () => deleteFromDeepSign(documentId, config));
  return mayBeStarted || isDeleted;
}

/** Alias shown to signees when the workflow engine, not a person, starts the run. */
const SYSTEM_INITIATOR = 'System';

/**
 * Upload a document to DeepSign and start the signing process.
 *
 * Extracted from the callable so a Firestore trigger can start a run too: the `esign`
 * workflow action cannot invoke `esignSendDocument`, because that is an onCall with
 * enforceAppCheck (spec 2026-08-15 §2.4).
 *
 * NB the signees are NOT chosen here — `scanPredefined` makes DeepSign read the signature
 * fields out of the PDF itself. The workflow action's resolved responsible person is
 * therefore the *initiator* of the run, not necessarily its signee.
 */
export async function startSignatureRun(
  opts: StartSignatureRunOptions,
): Promise<{ esignId: string; documentId: string; signees: unknown[] }> {
  const {
    tenantId, ownerUserId = '', storagePath,
    initiatorAliasName = SYSTEM_INITIATOR, comment,
    signatureMode = 'timestamp', jurisdiction = 'zertes',
    sendMail = 'all', source = 'cf-generated', sourceRef, expectedSigners,
  } = opts;

  if (!storagePath) throw new HttpsError('invalid-argument', 'storagePath required');

  const filename = storagePath.split('/').pop() ?? 'document.pdf';
  const documentName = opts.documentName || filename;
  // the signers see this name; a file in the private bucket has a technical one
  const uploadName = opts.fromPrivateBucket ? `${documentName.replace(/[\\/]/g, '-')}.pdf` : filename;

  const db = getFirestore();
  // Pre-create the esignList record with status 'uploading'
  const runs = db.collection(EsignCollection);
  const docRef = opts.esignId ? runs.doc(opts.esignId) : runs.doc();
  const esignId = docRef.id;
  const now = Timestamp.now();
  const record = {
    esignId,
    tenantId,
    ownerUserId,
    source,
    ...(sourceRef ? { sourceRef } : {}),
    documentName,
    storagePath,
    deepsignDocumentId: '',
    documentStatus: 'uploading',
    signatureMode,
    jurisdiction,
    ...(comment ? { comment } : {}),
    initiatorAliasName,
    signees: [],
    events: [{ type: 'created', at: now }],
    createdAt: now,
    updatedAt: now,
  };
  // a run with a given id is created once
  await (opts.esignId ? docRef.create(record) : docRef.set(record));

  const timeout = (ms: number) => (expectedSigners ? { timeout: ms } : {});
  let uploadedId = '';
  let mayBeStarted = false;
  try {
    // Download PDF and acquire token in parallel
    const [buffer, token] = await Promise.all([
      opts.fromPrivateBucket ? downloadFromStorage(storagePath, privateBucket()) : downloadFromStorage(storagePath),
      getDeepSignAccessToken(expectedSigners && CALL_TIMEOUT_MS),
    ]);
    if (opts.expectedHash && createHash('sha256').update(buffer).digest('hex') !== opts.expectedHash) {
      throw new HttpsError('aborted', `run refused: ${CONTENT_CHANGED}`, { reason: CONTENT_CHANGED });
    }
    const apiBase = getEsignApiBase();

    const webhookToken = newDocumentWebhookToken(esignId);
    const projectId = process.env['GCLOUD_PROJECT'] ?? '';
    const webhookBase = `https://${REGION}-${projectId}.cloudfunctions.net/webhooks/deepsign`;
    const webhookUrl = `${webhookBase}?esignId=${esignId}&token=${webhookToken}`;

    const docData = {
      initiatorAliasName,
      sendMail,
      ...(comment ? { comment } : {}),
      signatureMode,
      jurisdiction,
      scanPredefined: true,
      // DeepSign callback registration (per int OpenAPI: AddDocumentFile schema).
      // `callbacks`/`documentStatusUrl` are NOT real fields — DeepSign silently drops them.
      callbackUrl: webhookUrl,
      callbackEventTypes: ['signee-completed', 'document-completed'],
      // Fresh per document and stored nowhere: DeepSign gets no key that could forge our URL token.
      callbackSecret: randomBytes(32).toString('hex'),
    };

    const formData = new FormData();
    formData.set('data', new Blob([JSON.stringify(docData)], { type: 'application/json' }));
    formData.set('file', new Blob([buffer], { type: 'application/pdf' }), uploadName);

    // Upload to DeepSign
    const uploadResponse = await axios.post<{
      documentId: string;
      documentStatus: string;
      signees: unknown[];
      signeesOrdered: boolean;
      creationTime: string;
    }>(
      `${apiBase}/documents/file`,
      formData,
      { headers: { Authorization: `Bearer ${token}` }, ...timeout(UPLOAD_TIMEOUT_MS) },
    );

    const { documentId, signees, creationTime } = uploadResponse.data;
    uploadedId = documentId;
    // DeepSign's raw signees carry nested-array properties Firestore rejects; project
    // onto our flat EsignSignee shape before persisting/returning.
    const mappedSignees = mapDeepSignSignees(signees);

    // NB: do NOT persist DeepSign's raw `signeesOrdered` — it is not part of EsignRecord
    // and DeepSign returns it as a nested-array ordering structure, which Firestore rejects.
    await docRef.update({
      deepsignDocumentId: documentId,
      documentStatus: 'draft',
      signees: mappedSignees,
      deepsignCreationTime: String(creationTime ?? ''),
      updatedAt: FieldValue.serverTimestamp(),
    });

    if (expectedSigners && signerMismatch(mappedSignees, expectedSigners)) {
      throw new HttpsError('failed-precondition', `run refused: ${SIGNATURE_FIELDS_MISSING}`, { reason: SIGNATURE_FIELDS_MISSING });
    }

    if (opts.mayStart && !await opts.mayStart()) throw new HttpsError('aborted', 'run withdrawn before its start');

    // Start the signing process
    mayBeStarted = true;
    await axios.put(
      `${apiBase}/documents/${documentId}/start`,
      {},
      { headers: { Authorization: `Bearer ${token}` }, ...timeout(CALL_TIMEOUT_MS) },
    );
    if (opts.mayStart && !await opts.mayStart()) throw new HttpsError('aborted', 'run withdrawn during its start');

    const startedAt = Timestamp.now();
    await docRef.update({
      documentStatus: 'in-progress',
      startedAt,
      updatedAt: FieldValue.serverTimestamp(),
      events: FieldValue.arrayUnion({ type: 'started', at: startedAt }),
    });

    logger.info('esignSendDocument: started', { esignId, documentId });
    return { esignId, documentId, signees: mappedSignees };

  } catch (err: unknown) {
    // Surface DeepSign's actual error body (axios only exposes "status code NNN" in .message).
    const message = expectedSigners ? errorTextWithoutNames(err)
      : axios.isAxiosError(err) && err.response
        ? `HTTP ${err.response.status}: ${JSON.stringify(err.response.data)}`
        : err instanceof Error ? err.message : String(err);
    const recordError = () => docRef.update({
      documentStatus: 'error',
      errorMessage: message,
      updatedAt: FieldValue.serverTimestamp(),
      events: FieldValue.arrayUnion({ type: 'error', at: Timestamp.now(), payload: { message } }),
    });
    if (expectedSigners) {
      const record = (write: () => Promise<unknown>) => write().catch(() => logger.warn('esignSendDocument: could not record the error', { esignId }));
      if (mayBeStarted && !isRefusal(err)) {
        // first the state that is right if the removal, or this function, does not get to its end
        await record(() => docRef.update({
          documentStatus: 'in-progress', startedAt: Timestamp.now(), errorMessage: SEND_UNCLEAR, updatedAt: FieldValue.serverTimestamp(),
        }));
        if (!await removeFromDeepSign(esignId, uploadedId, true)) {
          logger.error('esignSendDocument: not known whether the run was started', { esignId, error: message });
          throw new HttpsError('internal', `run not confirmed: ${SEND_UNCLEAR}`, { reason: SEND_UNCLEAR });
        }
        await record(recordError);
      } else {
        await record(recordError);
        // not started, or refused by DeepSign
        if (uploadedId) await removeFromDeepSign(esignId, uploadedId, false);
      }
    } else {
      await recordError();
    }
    logger.error('esignSendDocument: failed', { esignId, error: message });
    if (expectedSigners && err instanceof HttpsError) throw err;
    throw new HttpsError('internal', `DeepSign upload failed: ${message}`);
  }
}

/** The options a caller of `esignSendDocument` may choose; everything else is set by the server. */
const CLIENT_RUN_KEYS = [
  'storagePath', 'documentName', 'initiatorAliasName', 'comment', 'signatureMode', 'jurisdiction',
  'sendMail', 'source', 'sourceRef',
] as const satisfies readonly (keyof StartSignatureRunOptions)[];

/**
 * Picks the run options out of a client request: unknown keys are dropped, empty (null) ones too.
 * The minutes of a meeting are the only documents the app sends with a `sourceRef`; every other
 * source is started by the server, so any other `sourceRef` is refused.
 */
export function clientRunOptions(data: unknown): Omit<StartSignatureRunOptions, 'tenantId' | 'ownerUserId'> {
  const request = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  const options: Partial<Record<(typeof CLIENT_RUN_KEYS)[number], string>> = {};
  for (const key of CLIENT_RUN_KEYS) {
    const value = request[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string') throw new HttpsError('invalid-argument', `${key} must be a string`);
    options[key] = value;
  }
  if (!options.storagePath) throw new HttpsError('invalid-argument', 'storagePath required');
  if (options.sourceRef !== undefined && !options.sourceRef.startsWith(`${MeetingModelName}.`)) {
    throw new HttpsError('invalid-argument', 'sourceRef not allowed');
  }
  return options as Omit<StartSignatureRunOptions, 'tenantId' | 'ownerUserId'>;
}

export const esignSendDocument = onSecureCall<EsignSendDocumentRequest>('esignSendDocument',
  { region: REGION, enforceAppCheck: true, secrets: ALL_ESIGN_SECRETS },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Authentication required');

    const userId = request.auth.uid;
    // Derive the tenant from the caller's user doc — token.tenantId is never
    // minted in this project, so reading it yielded an empty tenant (H-5).
    const tenantId = (await getCallerTenants(userId))[0] ?? '';
    const options = clientRunOptions(request.data);
    if (!options.initiatorAliasName) throw new HttpsError('invalid-argument', 'initiatorAliasName required');
    await assertStoragePathAccess(userId, options.storagePath);

    return startSignatureRun({ ...options, tenantId, ownerUserId: userId });
  },
);
