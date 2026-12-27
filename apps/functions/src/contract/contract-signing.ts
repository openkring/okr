// apps/functions/src/contract/contract-signing.ts
//
// What happens to a contract after it was sent for signature (spec 1.246, «Signature»). `syncContractSigning` is the only
// way the state of a run gets into the contract: the trigger on `esignList`, the contract page and the nightly job all call
// it, in any order and as often as they like.
import { createHash } from 'crypto';
import { FieldValue, getFirestore, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import axios from 'axios';

import { applyDerivedFields, type SigningState } from '@okr/business-contract-util';
import {
  ContractDocumentCollection, ContractDocumentRef, ContractModel, EsignCollection, type EsignDocumentStatus, type EsignRecord, type SigningInfo,
} from '@okr/shared-models';
import { DateFormat, getTodayStr, parseDate, zurichStoreDate } from '@okr/shared-util-core';

import { privateBucket } from '../_storage/private-bucket';
import { deepSignConfig, deleteFromDeepSign, documentUrlOf, errorTextWithoutNames, SEND_UNCLEAR, withdrawFromDeepSign } from '../esign/esign-send-document';
import { CONTRACT_RUN_PREFIX, MAX_FILE_BYTES } from '../esign/shared';
import { createFirestoreDeps } from '../workflow/firestore-deps';
import type { NewTask } from '../workflow/types';
import { buildContractDocument, contractDocumentPath, type DocData, nextVersionOf, upsertDocumentRef } from './contract-document.util';
import { contractRefOf, documentRefOf, documentsOf, isRecordKey, refusal } from './generate-contract';

const CF = 'contractSigning';

/** So long after its start, a run that did not get to the signers counts as failed. Sending takes four minutes at most. */
const START_LIMIT_MS = 10 * 60 * 1000;
const DOWNLOAD_TIMEOUT_MS = 30_000;
/** the answer of `deepSignStatus` for a document that DeepSign does not know */
const NOT_FOUND = 'not-found';
const TASK_DUE_DAYS = 7;

export interface DeepSignAnswer {
  status: string;
  documentUrl?: string;
  /** ISO date of the last signature, when DeepSign names it */
  completedAt?: string;
}

export interface SigningDeps {
  readRun(esignId: string): Promise<EsignRecord | undefined>;
  updateRun(esignId: string, patch: Partial<EsignRecord>): Promise<void>;
  deepSignStatus(deepsignDocumentId: string): Promise<DeepSignAnswer>;
  downloadSigned(documentUrl: string): Promise<Buffer>;
  /** rejects unless DeepSign confirms it */
  withdraw(deepsignDocumentId: string): Promise<void>;
  /** deletes a document that nobody was asked to sign; rejects unless DeepSign confirms it */
  discard(deepsignDocumentId: string): Promise<void>;
  createTask(task: NewTask): Promise<void>;
}

// ──────────────────────────────────────────
// State
// ──────────────────────────────────────────

/** The state that follows from the one of the run. `signed` still has to be filed. */
export function nextSigningState(runStatus: string | undefined, current: SigningInfo, nowMs: number): SigningState {
  if (current.state === 'filed' || current.state === 'signed') return current.state;
  // also after the run counted as over: a signed contract is never lost
  if (runStatus === 'signed') return 'signed';
  if (current.state !== 'running') return current.state;
  if (runStatus === 'rejected' || runStatus === 'withdrawn') return runStatus;
  if (runStatus === 'error') return 'failed';
  const isNotStarted = runStatus === undefined || runStatus === 'uploading' || runStatus === 'draft';
  return isNotStarted && isStartOver(current, nowMs) ? 'failed' : 'running';
}

/** A start that cannot be read counts as long ago, or the contract would stay locked. */
function isStartOver({ startedAt }: SigningInfo, nowMs: number): boolean {
  const start = parseDate(startedAt, DateFormat.StoreDateTime, false);
  return !start || nowMs - start.getTime() >= START_LIMIT_MS;
}

/** What is known about a run after it was checked. */
interface Checked {
  state: SigningState;
  /** the run that belongs to the file */
  run?: EsignRecord;
  /** what DeepSign answered, if it was asked */
  deepSign?: string;
  /** nobody knows yet whether the signers were asked */
  isUnclear: boolean;
}

/** Brings the state of a run into the contract, and files the signed contract. Rejects when DeepSign was asked and gives no answer. */
export async function syncContractSigning(docKey: string, opts: { askDeepSign: boolean }, deps: SigningDeps = firestoreSigningDeps()): Promise<SigningState> {
  return (await checkRun(docKey, opts, deps)).state;
}

async function readSigning(docKey: string): Promise<SigningInfo | undefined> {
  return (await documentRefOf(docKey).get()).get('signing') as SigningInfo | undefined;
}

async function checkRun(docKey: string, { askDeepSign }: { askDeepSign: boolean }, deps: SigningDeps): Promise<Checked> {
  const signing = await readSigning(docKey);
  if (!signing) {
    logger.warn(`${CF}: ${docKey} has no run`);
    return { state: 'failed', isUnclear: false };
  }
  if (signing.state === 'filed') return { state: 'filed', isUnclear: false };

  const stored = await deps.readRun(signing.esignId);
  const run = stored?.sourceRef === `${CONTRACT_RUN_PREFIX}${docKey}` ? stored : undefined;
  let status: EsignDocumentStatus | undefined = run?.documentStatus;
  let answer: DeepSignAnswer | undefined;
  const isOpen = status === 'uploading' || status === 'draft' || status === 'in-progress';
  if (run && askDeepSign && signing.state === 'running' && isOpen && run.deepsignDocumentId) {
    answer = await deps.deepSignStatus(run.deepsignDocumentId);
    status = await applyAnswer(run, signing, answer, deps);
  }

  const next = nextSigningState(status, signing, Date.now());
  if (next === 'signed') return { state: await fileSigned(docKey, signing, run, answer, deps), run, deepSign: answer?.status, isUnclear: false };
  // a run that did not get to the signers is over for good
  if (next === 'failed' && run && (status === 'uploading' || status === 'draft')) await closeRun(run, answer?.status === 'draft', deps);
  const state = await changeState(docKey, signing, next);
  const isUnclear = state === 'running' && run?.errorMessage === SEND_UNCLEAR && answer?.status !== 'in-progress';
  return { state, run, deepSign: answer?.status, isUnclear };
}

/** Takes over what DeepSign says into the record of the run. Returns the status that counts. */
async function applyAnswer(run: EsignRecord, signing: SigningInfo, { status, completedAt }: DeepSignAnswer, deps: SigningDeps): Promise<EsignDocumentStatus> {
  const { esignId } = signing;
  const isUnclear = run.errorMessage === SEND_UNCLEAR;
  const cleared = isUnclear ? { errorMessage: '' } : {};
  switch (status) {
    case 'signed': case 'rejected': case 'withdrawn': {
      const completed = completedAt ? new Date(completedAt) : undefined;
      const isDate = completed !== undefined && !Number.isNaN(completed.getTime());
      await deps.updateRun(esignId, {
        documentStatus: status, ...cleared, ...(isDate && { completionTime: Timestamp.fromDate(completed) as unknown as EsignRecord['completionTime'] }),
      });
      return status;
    }
    case 'in-progress':
      if (isUnclear || run.documentStatus !== 'in-progress') await deps.updateRun(esignId, { documentStatus: 'in-progress', ...cleared });
      return 'in-progress';
    case 'draft': case NOT_FOUND:
      if (!isUnclear) {
        if (run.documentStatus === 'in-progress') logger.warn(`${CF}: a started run is ${status} at DeepSign`, { esignId });
        return run.documentStatus;
      }
      return await closeRun(run, status === 'draft', deps) || isStartOver(signing, Date.now()) ? 'error' : 'in-progress';
    default:
      logger.warn(`${CF}: unknown state at DeepSign: ${status}`, { esignId });
      return 'in-progress';
  }
}

/** Ends a run that did not get to the signers. False when its draft could not be deleted; then it is ended all the same once its time is over. */
async function closeRun(run: EsignRecord, isDraft: boolean, deps: SigningDeps): Promise<boolean> {
  const isGone = !isDraft || await deps.discard(run.deepsignDocumentId).then(() => true, () => false);
  if (isGone) await deps.updateRun(run.esignId, { documentStatus: 'error', errorMessage: 'send-failed' });
  return isGone;
}

/** Changes the state, unless somebody else did so in the meantime. Returns the state that is stored. */
async function changeState(docKey: string, from: SigningInfo, state: SigningState): Promise<SigningState> {
  if (from.state === state) return state;
  return getFirestore().runTransaction(async (tx) => {
    const stored = (await tx.get(documentRefOf(docKey))).get('signing') as SigningInfo | undefined;
    if (!stored || stored.esignId !== from.esignId || stored.state !== from.state) return stored?.state ?? state;
    tx.update(documentRefOf(docKey), { signing: { ...stored, state } });
    return state;
  });
}

// ──────────────────────────────────────────
// Filing
// ──────────────────────────────────────────

/** Files the signed contract. Never throws because of DeepSign or the bucket: it then stays `signed` and can be filed later. */
async function fileSigned(docKey: string, signing: SigningInfo, run: EsignRecord | undefined, answer: DeepSignAnswer | undefined, deps: SigningDeps): Promise<SigningState> {
  let filed: { isFirst: boolean; task: Omit<NewTask, 'assignee'> } | undefined;
  try {
    filed = await saveSigned(docKey, signing, run, answer, deps);
  } catch (error) {
    logger.error(`${CF}: ${docKey} is signed, but could not be filed`, { esignId: signing.esignId, error: errorTextWithoutNames(error) });
  }
  if (!filed) return changeState(docKey, signing, 'signed');
  if (filed.isFirst) {
    logger.info(`${CF}: filed ${docKey}`, { esignId: signing.esignId });
    await createTaskFor(signing.startedBy, filed.task, deps);
  }
  return 'filed';
}

const signedKeyOf = (docKey: string): string => `${docKey}_signed`;

/** Undefined when it cannot be filed now. `isFirst`: this very call filed it, and nobody before. */
async function saveSigned(
  docKey: string, signing: SigningInfo, run: EsignRecord | undefined, answer: DeepSignAnswer | undefined, deps: SigningDeps,
): Promise<{ isFirst: boolean; task: Omit<NewTask, 'assignee'> } | undefined> {
  const signedKey = signedKeyOf(docKey);
  const contractKey = String((await documentRefOf(docKey).get()).get('contractKey') ?? '');
  const tenantId = run?.tenantId;
  const contract = isRecordKey(contractKey) ? (await contractRefOf(contractKey).get()).data() : undefined;
  if (!run || !tenantId || !isOfTenant(contract, tenantId)) {
    logger.warn(`${CF}: ${docKey} is signed, but its contract or its run is not there`, { esignId: signing.esignId });
    return undefined;
  }

  const path = contractDocumentPath(tenantId, contractKey, signedKey, 'signed.pdf');
  let file: { size: number; hash: string } | undefined;
  if (!(await documentRefOf(signedKey).get()).exists) {
    const documentUrl = answer?.documentUrl ?? (await deps.deepSignStatus(run.deepsignDocumentId)).documentUrl;
    if (!documentUrl) throw new Error('DeepSign names no signed file');
    const content = await deps.downloadSigned(documentUrl);
    await privateBucket().file(path).save(content, { metadata: { contentType: 'application/pdf' } });
    file = { size: content.length, hash: createHash('sha256').update(content).digest('hex') };
  }
  const signingDate = lastSignatureDay(run, answer);

  return getFirestore().runTransaction(async (tx) => {
    const [sentSnap, signedSnap, contractSnap] = await tx.getAll(documentRefOf(docKey), documentRefOf(signedKey), contractRefOf(contractKey));
    const sent = sentSnap.data();
    const current = contractSnap.data();
    const stored = sent?.['signing'] as SigningInfo | undefined;
    if (!sent || stored?.esignId !== signing.esignId || !isOfTenant(current, tenantId)) return undefined;

    const name = String(current['name'] ?? '');
    const task = {
      tenantId, name: 'Vertrag unterschrieben', dueInDays: TASK_DUE_DAYS, relatedModelType: 'contract', relatedKey: `contract.${contractKey}`, linkKey: `contract.${contractKey}`,
      notes: `Der Vertrag «${name}» ist unterschrieben und abgelegt.`,
    };
    if (stored.state !== 'filed') tx.update(documentRefOf(docKey), { signing: { ...stored, state: 'filed' } });
    // the other report of the same signature was faster
    if (signedSnap.exists || !file) return signedSnap.exists ? { isFirst: false, task } : undefined;

    const title = `${name} (unterschrieben)`;
    const today = getTodayStr();
    const refs = documentsOf(current);
    // a newer file that took its place stays; the signed one then gets an entry of its own
    const role = refs.find((ref) => ref.docKey === docKey)?.role ?? 'contract';
    const ref: ContractDocumentRef = { docKey: signedKey, role, title, docState: 'signed' };
    tx.create(documentRefOf(signedKey), {
      ...buildContractDocument({
        contractKey, title, path, mimeType: 'application/pdf', ...file, authorKey: '', priorVersionKey: docKey, version: nextVersionOf(sent),
      }, current, today),
      authorName: 'DeepSign',
      ...(sent['generated'] && { generated: sent['generated'] }),
    });
    tx.update(contractRefOf(contractKey), { documents: upsertDocumentRef(refs, ref, docKey), ...activated(current, tenantId, signingDate, today) });
    return { isFirst: true, task };
  });
}

function isOfTenant(contract: DocData | undefined, tenantId: string): contract is DocData {
  const tenants = contract?.['tenants'];
  return Array.isArray(tenants) && tenants.includes(tenantId);
}

/** What changes in a contract that was not in force yet. */
function activated(contract: DocData, tenantId: string, signingDate: string, today: string): Partial<ContractModel> {
  // a stored contract may lack newer fields
  const current: ContractModel = { ...new ContractModel(tenantId), ...contract };
  if (current.state !== 'draft' && current.state !== 'negotiating') return {};
  const { state, nextDeadline, nextDeadlineKind, index } = applyDerivedFields({ ...current, state: 'active', signingDate }, today);
  return { state, signingDate, nextDeadline, nextDeadlineKind, index };
}

/** The day of the last signature in Switzerland; today when it is not known. */
function lastSignatureDay({ signees = [], completionTime }: EsignRecord, answer: DeepSignAnswer | undefined): string {
  const signed = signees.map(({ signedTime }) => signedTime);
  // the report about the last signer can be missing, or come after the one about the whole document
  const isComplete = completionTime !== undefined || (signed.length > 0 && signed.every(Boolean));
  const times = isComplete ? [completionTime, ...signed].map((time) => time?.toDate().getTime()) : [];
  if (answer?.completedAt) times.push(new Date(answer.completedAt).getTime());
  const known = times.filter((time): time is number => typeof time === 'number' && !Number.isNaN(time));
  return zurichStoreDate(known.length > 0 ? new Date(Math.max(...known)) : new Date());
}

/** Tells the user who sent the contract. Never throws: the contract is filed. */
async function createTaskFor(uid: string, task: Omit<NewTask, 'assignee'>, deps: SigningDeps): Promise<void> {
  try {
    const user = isRecordKey(uid) ? (await getFirestore().collection('users').doc(uid).get()).data() : undefined;
    const assignee = await createFirestoreDeps().avatarFor(String(user?.['personKey'] ?? ''), task.tenantId);
    if (assignee) await deps.createTask({ ...task, assignee });
    else logger.warn(`${CF}: nobody to tell about ${task.relatedKey}`);
  } catch (error) {
    logger.error(`${CF}: could not create the task for ${task.relatedKey}`, { error: errorTextWithoutNames(error) });
  }
}

// ──────────────────────────────────────────
// Who calls
// ──────────────────────────────────────────

/** What the user did on the contract page. `check` and `retry` do the same: they bring the contract up to date. */
export async function manageRun(docKey: string, action: 'check' | 'withdraw' | 'retry', deps: SigningDeps = firestoreSigningDeps()): Promise<{ state: SigningState; isUnclear: boolean }> {
  try {
    return action === 'withdraw' ? await withdrawRun(docKey, deps) : await checkRun(docKey, { askDeepSign: true }, deps);
  } catch (error) {
    if (!axios.isAxiosError(error)) throw error;
    logger.warn(`${CF}: no answer from DeepSign for ${docKey}`, { error: errorTextWithoutNames(error) });
    throw refusal('unavailable', 'no-answer');
  }
}

/** Asks DeepSign first: a contract that everybody has signed is filed instead. */
async function withdrawRun(docKey: string, deps: SigningDeps): Promise<Checked> {
  const checked = await checkRun(docKey, { askDeepSign: true }, deps);
  if (checked.state !== 'running') return checked;
  const signing = await readSigning(docKey);
  if (signing?.state !== 'running') return { ...checked, state: signing?.state ?? 'failed' };

  const { run, deepSign } = checked;
  if (run?.deepsignDocumentId && deepSign !== NOT_FOUND) {
    try {
      await (deepSign === 'draft' ? deps.discard(run.deepsignDocumentId) : deps.withdraw(run.deepsignDocumentId));
    } catch {
      // the last signature may have come in between
      const again = await checkRun(docKey, { askDeepSign: true }, deps);
      if (again.state !== 'running') return again;
      throw refusal('internal', 'not-withdrawn');
    }
  }
  const state = await changeState(docKey, signing, 'withdrawn');
  if (run && state === 'withdrawn') await deps.updateRun(signing.esignId, { documentStatus: 'withdrawn', ...(run.errorMessage && { errorMessage: '' }) });
  return { state, run, isUnclear: false };
}

/** For the trigger on `esignList`: a contract run is over. Never throws; the nightly job tries again. */
export async function onContractRunChanged(esignId: string, run: { sourceRef?: string; documentStatus: string }): Promise<void> {
  const docKey = (run.sourceRef ?? '').slice(CONTRACT_RUN_PREFIX.length);
  try {
    if (!isRecordKey(docKey) || (await readSigning(docKey))?.esignId !== esignId) {
      logger.warn(`${CF}: the run is not the one of its file, nothing changed`, { esignId, documentStatus: run.documentStatus });
      return;
    }
    await syncContractSigning(docKey, { askDeepSign: false });
  } catch (error) {
    logger.error(`${CF}: could not take over a run`, { esignId, error: errorTextWithoutNames(error) });
  }
}

const NIGHTLY_LIMIT = 50;
/** No new run is started after this time. One takes a fraction of a second, but up to 90 s when DeepSign hardly answers. */
const NIGHTLY_BUDGET_MS = 45_000;

/** Nightly: asks DeepSign about open runs, and files what could not be filed. */
export async function runContractSigningCheck(): Promise<void> {
  const deadline = Date.now() + NIGHTLY_BUDGET_MS;
  const open = await getFirestore().collection(ContractDocumentCollection).where('signing.state', 'in', ['running', 'signed']).limit(NIGHTLY_LIMIT).get();
  let failed = 0;
  let checked = 0;
  for (const { id } of open.docs) {
    if (Date.now() >= deadline) break;
    checked++;
    try {
      await syncContractSigning(id, { askDeepSign: true });
    } catch (error) {
      failed++;
      logger.warn(`${CF}: could not check ${id}`, { error: errorTextWithoutNames(error) });
    }
  }
  if (open.docs.length > 0) logger.info(`${CF}: checked ${checked} of ${open.docs.length} open runs, ${failed} without a result`);
}

// ──────────────────────────────────────────
// Firestore and DeepSign
// ──────────────────────────────────────────

const OVER: readonly unknown[] = ['signed', 'rejected', 'withdrawn'];

export function firestoreSigningDeps(): SigningDeps {
  const runRef = (esignId: string) => getFirestore().collection(EsignCollection).doc(esignId);
  return {
    readRun: async (esignId) => {
      const data = isRecordKey(esignId) ? (await runRef(esignId).get()).data() : undefined;
      return data && ({ ...data, esignId } as EsignRecord);
    },
    // DeepSign may have reported the end of the run meanwhile, which counts more
    updateRun: (esignId, patch) => getFirestore().runTransaction(async (tx) => {
      const snap = await tx.get(runRef(esignId));
      if (snap.exists && !OVER.includes(snap.get('documentStatus'))) tx.update(runRef(esignId), { ...patch, updatedAt: FieldValue.serverTimestamp() });
    }),
    deepSignStatus: async (documentId) => {
      const config = await deepSignConfig();
      try {
        const { data } = await axios.get<{ documentStatus?: unknown; documentUrl?: unknown; completionTime?: unknown }>(documentUrlOf(documentId), config);
        const { documentStatus, documentUrl, completionTime } = data;
        return {
          status: String(documentStatus ?? ''),
          ...(typeof documentUrl === 'string' && documentUrl && { documentUrl }),
          ...(typeof completionTime === 'string' && completionTime && { completedAt: completionTime }),
        };
      } catch (error) {
        if (axios.isAxiosError(error) && error.response?.status === 404) return { status: NOT_FOUND };
        throw error;
      }
    },
    downloadSigned: async (documentUrl) => {
      if (new URL(documentUrl).protocol !== 'https:') throw new Error('the link to the signed file is not safe');
      const { data } = await axios.get<ArrayBuffer>(documentUrl, {
        responseType: 'arraybuffer', timeout: DOWNLOAD_TIMEOUT_MS, signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS), maxContentLength: MAX_FILE_BYTES,
      });
      const content = Buffer.from(data);
      if (content.length > MAX_FILE_BYTES || !content.subarray(0, 1024).includes('%PDF-')) throw new Error('the signed file is not a PDF, or too large');
      return content;
    },
    withdraw: async (documentId) => { await withdrawFromDeepSign(documentId); },
    discard: async (documentId) => { await deleteFromDeepSign(documentId); },
    createTask: (task) => createFirestoreDeps().createTask(task),
  };
}
