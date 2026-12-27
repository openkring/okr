// apps/functions/src/contract/sign-contract.ts
//
// Sends the newest file of a contract for signature (spec 1.246, «Signature»). A generated file is rendered again with the
// signature patterns and becomes a new version; an uploaded PDF is sent as it is. The browser names keys only: names,
// addresses and emails are read here.
import { createHash } from 'crypto';
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { HttpsError } from 'firebase-functions/v2/https';

import {
  arePartiesStill, contractBaseOf, lastGenerated, type GenerateInput, type ManageSigningRequest, type ManageSigningResponse,
  type SendForSignatureRequest, type SendForSignatureResponse,
} from '@okr/business-contract-util';
import { EsignCollection, type GeneratedInfo, type SigningInfo } from '@okr/shared-models';
import { DateFormat, getAvatarName, getTodayStr } from '@okr/shared-util-core';

import { onSecureCall } from '../_shared/secure-call';
import { privateBucket } from '../_storage/private-bucket';
import { CONTENT_CHANGED, SEND_UNCLEAR, SIGNATURE_FIELDS_MISSING, startSignatureRun } from '../esign/esign-send-document';
import { ALL_ESIGN_SECRETS, CONTRACT_RUN_PREFIX } from '../esign/shared';
import { resolvePayee } from '../pdf/qr-slip';
import { checkRateLimit } from '../pdf/rate-limiter';
import type { RenderOverrides } from '../pdf/render-document';
import { loadViewer, loadWritableContract, type ContractCaller } from './caller';
import { nextVersionOf } from './contract-document.util';
import { manageRun } from './contract-signing';
import {
  checkSave, contractRefOf, discardFile, documentRefOf, documentsOf, firestoreGenerateDeps, isRecordKey, loadSigners, MIN_INTERVAL_MS,
  prepareContractDocument, PREVIEW_URL_TTL_MS, readSavedState, refusal, render, savedPath, saveGeneratedDocument,
  type SavedState, type SaveTarget, type Signer,
} from './generate-contract';

const CF = 'sendContractForSignature';

/** What would be sent, as the user confirms it. */
interface Outgoing {
  signers: Signer[];
  fingerprint: string;
  /** shown to the signers as the one who asks */
  senderName: string;
  /** a generated file still has to be rendered */
  source: { input: GenerateInput; payload: Record<string, unknown>; generated: GeneratedInfo; slip: RenderOverrides } | { path: string; hash: string };
  today: string;
}

/** The signed file gets the key of the sent one with `_signed` behind it, 64 characters at most. */
const isSendableKey = (key: unknown): key is string => typeof key === 'string' && /^[A-Za-z0-9_-]{1,57}$/.test(key);

/** Shows who would sign what (`prepare`), then sends exactly that (`start`). */
export const sendContractForSignature = onSecureCall<SendForSignatureRequest, SendForSignatureResponse>(CF, {
  region: 'europe-west6',
  enforceAppCheck: true,
  memory: '2GiB',
  // at worst 90 s to render (browser, content, PDF) and 105 s for DeepSign, see `esign-send-document.ts`; the rest is for our own storage
  timeoutSeconds: 240,
  minInstances: 0,
  maxInstances: 10,
  concurrency: 1,
  secrets: [...ALL_ESIGN_SECRETS],
}, async (request) => {
  const viewer = await loadViewer(request, CF);
  const uid = request.auth?.uid ?? '';
  const { contractKey, baseDocKey, docKey, step, fingerprint } = request.data ?? {};
  if (typeof contractKey === 'string' && contractKey.length > 64) throw new HttpsError('invalid-argument', `${CF}: contractKey`);
  await loadWritableContract(viewer, contractKey, CF);
  if (!isSendableKey(baseDocKey) || !isSendableKey(docKey)) throw new HttpsError('invalid-argument', `${CF}: baseDocKey or docKey`);
  if (step !== 'prepare' && (step !== 'start' || typeof fingerprint !== 'string' || !fingerprint)) {
    throw new HttpsError('invalid-argument', `${CF}: step or fingerprint`);
  }
  const { tenantId } = viewer;
  const path = savedPath({ tenantId, contractKey, docKey, baseDocKey });

  const esignId = esignIdOf(contractKey, baseDocKey, docKey);
  const saved = await readSavedState({ tenantId, contractKey, docKey, baseDocKey }, (...refs) => getFirestore().getAll(...refs));
  const existing = step === 'start' ? runOf(saved, esignId) : undefined;
  if (existing) return answerRepeated(existing);

  // as the contract is now: a change while the file is rendered is found in the transaction
  const target: SaveTarget = { tenantId, contractKey, docKey, baseDocKey, base: contractBaseOf(saved.contract ?? {}) };
  checkSendable(saved, target);
  await checkRateLimit(uid, false, { scope: `contract-signature-${step}`, minIntervalMs: MIN_INTERVAL_MS });
  const outgoing = await collect(saved, tenantId);
  if (step === 'prepare') return showOutgoing(outgoing, docKey, uid, tenantId);
  if (outgoing.fingerprint !== fingerprint) throw refusal('aborted', 'contract-changed');
  return startRun(outgoing, target, { esignId, path, uid, viewer });
});

/** The same request always means the same run. The hash keeps a browser from naming the id of another one. */
function esignIdOf(...keys: string[]): string {
  return createHash('sha256').update(JSON.stringify(keys)).digest('hex').slice(0, 32);
}

/** The run that this very request has started before. */
function runOf({ document, chain }: SavedState, esignId: string): SigningInfo | undefined {
  return [document?.['signing'] as SigningInfo | undefined, chain[0]?.signing].find((signing) => signing?.esignId === esignId);
}

/** Answers a repeated request like the first one, also when that one failed. */
async function answerRepeated({ esignId, state }: SigningInfo): Promise<SendForSignatureResponse> {
  const reason = (await getFirestore().collection(EsignCollection).doc(esignId).get()).get('errorMessage');
  if (state === 'failed' || (state === 'running' && reason === SEND_UNCLEAR)) throw failureOf(reason);
  return { signers: [], esignId };
}

function failureOf(reason: unknown): HttpsError {
  if (reason === SEND_UNCLEAR) return refusal('internal', SEND_UNCLEAR);
  if (reason === CONTENT_CHANGED) return refusal('aborted', CONTENT_CHANGED);
  return reason === SIGNATURE_FIELDS_MISSING ? refusal('failed-precondition', SIGNATURE_FIELDS_MISSING) : refusal('internal', 'send-failed');
}

function checkSendable(saved: SavedState, target: SaveTarget): void {
  // the key belongs to a file that was not made by this request
  if (checkSave(saved, target) === 'repeated') throw refusal('aborted', 'contract-changed');
}

/** Collects what is sent, with all checks and without writing anything. */
async function collect({ contract = {}, chain }: SavedState, tenantId: string): Promise<Outgoing> {
  const [head] = chain;
  const generated = lastGenerated(chain)?.generated;
  if (!head || !generated) throw refusal('aborted', 'contract-changed');
  // the file still names the former party, and saving it would bring that party back
  const isParty = arePartiesStill(contract, generated);
  if (!isParty.recipient || !isParty.sender) throw refusal('failed-precondition', 'parties-changed');

  const today = getTodayStr();
  const senderName = getAvatarName(generated.sender);
  const deps = firestoreGenerateDeps();
  if (!head.generated) {
    if (head.mimeType !== 'application/pdf') throw refusal('failed-precondition', 'not-a-pdf');
    const signers = await loadSigners(generated.signers, tenantId, deps);
    const file = (await documentRefOf(head.okey).get()).data();
    const path = String(file?.['fullPath'] ?? '');
    const { hash } = await readStoredFile(path);
    // the content is not the one that was registered; an old record has no hash to compare
    if (file?.['hash'] && file['hash'] !== hash) throw refusal('aborted', 'contract-changed');
    return { signers, senderName, today, source: { path, hash }, fingerprint: hashOf([head.okey, hash, signers]) };
  }
  const { templateKey, templateVersion, answers, recipient, contact, sender, signers: people } = generated;
  const input: GenerateInput = {
    templateKey, templateVersion, answers, people: { recipient, ...(contact && { contact }), sender, signers: people }, standard: contractBaseOf(contract).standard,
  };
  const prepared = await prepareContractDocument(input, tenantId, { patterns: 'required', documentVersion: nextVersionOf(head), today }, deps);
  const { payload, signers } = prepared;
  const slip = await readSlip(templateKey, tenantId, deps);
  return {
    signers, senderName: getAvatarName(prepared.generated.sender), today, source: { input, payload, generated: prepared.generated, slip },
    fingerprint: hashOf([templateKey, templateVersion, payload, signers, slip]),
  };
}

/** What the renderer adds to the payload: the payee and the payment slip. Read once, so that what is compared is what is printed. */
async function readSlip(templateKey: string, tenantId: string, deps: ReturnType<typeof firestoreGenerateDeps>): Promise<RenderOverrides> {
  const template = await deps.readTemplate(templateKey);
  return {
    payee: await resolvePayee(getFirestore(), tenantId, template?.payeeOrgId),
    attachQrSlip: !!template?.attachQrSlip, qrSlipWithAmount: !!template?.qrSlipWithAmount,
  };
}

async function readStoredFile(path: string): Promise<{ size: number; hash: string }> {
  const [content] = await privateBucket().file(path).download();
  return { size: content.length, hash: createHash('sha256').update(content).digest('hex') };
}

function hashOf(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** A link to the exact file. Nothing is saved in the contract. */
async function showOutgoing({ signers, fingerprint, source }: Outgoing, docKey: string, uid: string, tenantId: string): Promise<SendForSignatureResponse> {
  // the key keeps two open pages of one user apart
  let path = `tenant/${tenantId}/contract-previews/${uid}-signature-${docKey}.pdf`;
  if ('path' in source) path = source.path;
  else await render(source.input, source.payload, 'pdf', path, uid, tenantId, source.slip);
  const [url] = await privateBucket().file(path).getSignedUrl({
    version: 'v4', action: 'read', expires: Date.now() + PREVIEW_URL_TTL_MS, responseDisposition: 'inline; filename="contract.pdf"',
  });
  return { signers, url, fingerprint };
}

interface Attempt { esignId: string; path: string; uid: string; viewer: ContractCaller }

/** Saves the file with its run in one step, which keeps a second run out, and only then asks DeepSign. */
async function startRun(outgoing: Outgoing, target: SaveTarget, { esignId, path: newPath, uid, viewer }: Attempt): Promise<SendForSignatureResponse> {
  const { tenantId, contractKey, docKey, baseDocKey, base } = target;
  const { source, signers, today, senderName } = outgoing;
  const signing: SigningInfo = { esignId, state: 'running', startedAt: getTodayStr(DateFormat.StoreDateTime), startedBy: uid };
  const isUpload = 'path' in source;
  const sentKey = isUpload ? baseDocKey : docKey;
  const path = isUpload ? source.path : newPath;

  let existing: SigningInfo | undefined;
  let file: { size: number; hash: string } | undefined;
  try {
    if (!isUpload) {
      await render(source.input, source.payload, 'pdf', path, uid, tenantId, source.slip);
      file = await readStoredFile(path);
    }
    existing = await getFirestore().runTransaction(async (tx) => {
      const saved = await readSavedState(target, (...refs) => tx.getAll(...refs));
      const run = runOf(saved, esignId);
      if (run) return run;
      // the run of this request exists, but the file has got another one since
      if ((await tx.get(getFirestore().collection(EsignCollection).doc(esignId))).exists) throw refusal('aborted', 'contract-changed');
      checkSendable(saved, target);
      if (!isUpload && file) {
        saveGeneratedDocument(tx, {
          ...target, saved, standard: source.input.standard, generated: source.generated, signing, today,
          file: { path, mimeType: 'application/pdf', ...file, authorKey: viewer.personKey },
        });
      } else {
        tx.update(documentRefOf(baseDocKey), { signing });
        // it names the addresses of the signers, so it is shared with the members only by hand
        const documents = documentsOf(saved.contract).map(({ sharedWithMembers, ...ref }) => (
          ref.docKey === baseDocKey ? { ...ref, docState: 'final' } : { ...ref, ...(sharedWithMembers !== undefined && { sharedWithMembers }) }));
        tx.update(contractRefOf(contractKey), { documents });
      }
      return undefined;
    });
  } catch (error) {
    if (!isUpload) await discardFile(path, docKey);
    throw error;
  }
  if (existing) {
    if (!isUpload) await discardFile(path, docKey);
    return answerRepeated(existing);
  }

  try {
    await startSignatureRun({
      tenantId, ownerUserId: uid, storagePath: path, fromPrivateBucket: true, documentName: base?.standard.name, initiatorAliasName: senderName,
      sourceRef: `${CONTRACT_RUN_PREFIX}${sentKey}`, esignId, expectedSigners: signers.map(({ email }) => email),
      expectedHash: isUpload ? source.hash : file?.hash,
      // the user may have cancelled it on the contract page
      mayStart: async () => isRunning(await readSigning(sentKey), esignId),
    });
  } catch (error) {
    const reason = ((error as HttpsError)?.details as { reason?: string } | undefined)?.reason;
    // the signers may have been asked: the run stays open, so that nobody sends the contract a second time
    if (reason === SEND_UNCLEAR) await reopen(sentKey, esignId);
    else await markFailed(sentKey, esignId);
    throw failureOf(reason);
  }
  logger.info(`${CF}: sent ${sentKey} of contract ${contractKey} (tenant ${tenantId})`);
  return { signers, esignId };
}

const readSigning = async (docKey: string) => (await documentRefOf(docKey).get()).get('signing') as SigningInfo | undefined;
const isRunning = (signing: SigningInfo | undefined, esignId: string): signing is SigningInfo => signing?.esignId === esignId && signing.state === 'running';

/** Lets the contract be changed and sent again. Never throws: the user is told why the run failed. */
async function markFailed(docKey: string, esignId: string): Promise<void> {
  try {
    await getFirestore().runTransaction(async (tx) => {
      const signing = (await tx.get(documentRefOf(docKey))).get('signing') as SigningInfo | undefined;
      if (isRunning(signing, esignId)) tx.update(documentRefOf(docKey), { signing: { ...signing, state: 'failed' } });
    });
  } catch {
    logger.error(`${CF}: could not mark the run of ${docKey} as failed`);
  }
}

/** The user cancelled the run while it was started, and DeepSign has not confirmed it: it can still be signed. Never throws. */
async function reopen(docKey: string, esignId: string): Promise<void> {
  try {
    await getFirestore().runTransaction(async (tx) => {
      const signing = (await tx.get(documentRefOf(docKey))).get('signing') as SigningInfo | undefined;
      if (signing?.esignId === esignId && signing.state === 'withdrawn') tx.update(documentRefOf(docKey), { signing: { ...signing, state: 'running' } });
    });
  } catch {
    logger.error(`${CF}: could not reopen the run of ${docKey}`);
  }
}

const MANAGE = 'manageContractSigning';

/**
 * Looks after the run of a contract file (spec 1.246): asks DeepSign for its state, ends it, or files the signed contract.
 * The browser names the file only; its run is read here.
 */
export const manageContractSigning = onSecureCall<ManageSigningRequest, ManageSigningResponse>(MANAGE, {
  region: 'europe-west6',
  enforceAppCheck: true,
  // the signed file is held in memory
  memory: '512MiB',
  // at worst 150 s for DeepSign: ask, withdraw and ask again, each with a login, then the download
  timeoutSeconds: 180,
  minInstances: 0,
  maxInstances: 10,
  secrets: [...ALL_ESIGN_SECRETS],
}, async (request) => {
  const viewer = await loadViewer(request, MANAGE);
  const { contractKey, docKey, action } = request.data ?? {};
  await loadWritableContract(viewer, contractKey, MANAGE);
  if (!isRecordKey(docKey) || !['check', 'withdraw', 'retry'].includes(action)) throw new HttpsError('invalid-argument', `${MANAGE}: docKey or action`);
  const document = await documentRefOf(docKey).get();
  if (document.get('contractKey') !== contractKey || !document.get('signing')) throw new HttpsError('not-found', `${MANAGE}: no run for this file`);
  const { state, isUnclear, hint } = await manageRun(docKey, action);
  return { state, ...(isUnclear && { isUnclear }), ...(hint && { hint }) };
});
