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
  arePartiesStill, contractBaseOf, lastGenerated, type GenerateInput, type SendForSignatureRequest, type SendForSignatureResponse,
} from '@okr/business-contract-util';
import { EsignCollection, type GeneratedInfo, type SigningInfo } from '@okr/shared-models';
import { DateFormat, getAvatarName, getTodayStr } from '@okr/shared-util-core';

import { onSecureCall } from '../_shared/secure-call';
import { privateBucket } from '../_storage/private-bucket';
import { SIGNATURE_FIELDS_MISSING, startSignatureRun } from '../esign/esign-send-document';
import { ALL_ESIGN_SECRETS, CONTRACT_RUN_PREFIX } from '../esign/shared';
import { checkRateLimit } from '../pdf/rate-limiter';
import { loadViewer, loadWritableContract, type ContractCaller } from './caller';
import { nextVersionOf } from './contract-document.util';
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
  source: { input: GenerateInput; payload: Record<string, unknown>; generated: GeneratedInfo } | { path: string };
  today: string;
}

/** Shows who would sign what (`prepare`), then sends exactly that (`start`). */
export const sendContractForSignature = onSecureCall<SendForSignatureRequest, SendForSignatureResponse>(CF, {
  region: 'europe-west6',
  enforceAppCheck: true,
  memory: '2GiB',
  timeoutSeconds: 120,
  minInstances: 0,
  maxInstances: 10,
  concurrency: 1,
  secrets: [...ALL_ESIGN_SECRETS],
}, async (request) => {
  const viewer = await loadViewer(request, CF);
  const uid = request.auth?.uid ?? '';
  const { contractKey, baseDocKey, docKey, step, fingerprint } = request.data ?? {};
  await loadWritableContract(viewer, contractKey, CF);
  if (!isRecordKey(baseDocKey) || !isRecordKey(docKey)) throw new HttpsError('invalid-argument', `${CF}: baseDocKey or docKey`);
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
  if (step === 'prepare') return showOutgoing(outgoing, uid, tenantId);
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
  if (state !== 'failed') return { signers: [], esignId };
  const run = await getFirestore().collection(EsignCollection).doc(esignId).get();
  throw failureOf(run.get('errorMessage'));
}

function failureOf(reason: unknown): HttpsError {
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
    return { signers, senderName, today, source: { path: String(file?.['fullPath'] ?? '') }, fingerprint: hashOf([head.okey, file?.['hash'] ?? '', signers]) };
  }
  const { templateKey, templateVersion, answers, recipient, contact, sender, signers: people } = generated;
  const input: GenerateInput = {
    templateKey, templateVersion, answers, people: { recipient, ...(contact && { contact }), sender, signers: people }, standard: contractBaseOf(contract).standard,
  };
  const prepared = await prepareContractDocument(input, tenantId, { patterns: 'required', documentVersion: nextVersionOf(head), today }, deps);
  const { payload, signers } = prepared;
  return {
    signers, senderName: getAvatarName(prepared.generated.sender), today, source: { input, payload, generated: prepared.generated },
    fingerprint: hashOf([templateKey, templateVersion, payload, signers]),
  };
}

function hashOf(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** A link to the exact file. Nothing is saved in the contract. */
async function showOutgoing({ signers, fingerprint, source }: Outgoing, uid: string, tenantId: string): Promise<SendForSignatureResponse> {
  let path = `tenant/${tenantId}/contract-previews/${uid}-signature.pdf`;
  if ('path' in source) path = source.path;
  else await render(source.input, source.payload, 'pdf', path, uid, tenantId);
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
  try {
    let file: { size: number; hash: string } | undefined;
    if (!isUpload) {
      await render(source.input, source.payload, 'pdf', path, uid, tenantId);
      const [content] = await privateBucket().file(path).download();
      file = { size: content.length, hash: createHash('sha256').update(content).digest('hex') };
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
        const documents = documentsOf(saved.contract).map((ref) => (ref.docKey === baseDocKey ? { ...ref, docState: 'final' } : ref));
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
    });
  } catch (error) {
    await markFailed(sentKey, esignId);
    throw failureOf(((error as HttpsError)?.details as { reason?: string } | undefined)?.reason);
  }
  logger.info(`${CF}: sent ${sentKey} of contract ${contractKey} (tenant ${tenantId})`);
  return { signers, esignId };
}

/** Lets the contract be changed and sent again. Never throws: the user is told why the run failed. */
async function markFailed(docKey: string, esignId: string): Promise<void> {
  try {
    await getFirestore().runTransaction(async (tx) => {
      const signing = (await tx.get(documentRefOf(docKey))).get('signing') as SigningInfo | undefined;
      if (signing?.esignId === esignId && signing.state === 'running') tx.update(documentRefOf(docKey), { signing: { ...signing, state: 'failed' } });
    });
  } catch {
    logger.error(`${CF}: could not mark the run of ${docKey} as failed`);
  }
}
