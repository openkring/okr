import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { CallableRequest, HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { createHash } from 'crypto';

import { isContractChanged, signatureBlock } from '@okr/business-contract-util';
import { ContractCollection, ContractDocumentCollection, ContractDocumentRef, ContractModel, EsignCollection, EsignRecord, SigningInfo } from '@okr/shared-models';
import { getTodayStr } from '@okr/shared-util-core';

import { emitEvent } from '../workflow/emit';
import { IMGIX_PRIVATE_HOST, signImgixUrl, imgixPrivateToken } from '../_storage/imgix-sign';
import { privateBucket } from '../_storage/private-bucket';
import { CONTRACT_RUN_PREFIX } from '../esign/shared';
import { planContractScan, scanEventTarget } from './contract-scan';
import {
  ALLOWED_CONTRACT_MIME_TYPES, buildContractDocument, canReadContractData, canShareContractDocument, contractDocumentPath,
  DocData, MAX_CONTRACT_FILE_BYTES, needsRestamp, nextVersionOf, restampContractDocument, sharedDocumentRefs, upsertDocumentRef,
} from './contract-document.util';
import { loadViewer, loadWritableContract } from './caller';
import { activated, lastSignatureDay } from './contract-signing';

import { onSecureCall } from '../_shared/secure-call';
const REGION = 'europe-west6';
const CALLABLE = { region: REGION, enforceAppCheck: true, cors: true } as const;
const URL_TTL_MS = 10 * 60 * 1000;
const UPLOAD_TTL_MS = 15 * 60 * 1000;
/** files per transaction; Firestore takes 500 writes */
const RESTAMP_CHUNK = 400;
const DOC_ROLES = ['contract', 'annex', 'amendment', 'correspondence', 'other'];
const DOC_STATES = ['draft', 'redline', 'final', 'signed'];

/** Storage path for a contract file; an invalid key is the caller's fault, not an internal error. */
function filePath(tenantId: string, contractKey: string, docKey: string, fileName: string, cf: string): string {
  try {
    return contractDocumentPath(tenantId, contractKey, docKey, fileName);
  } catch {
    throw new HttpsError('invalid-argument', `${cf}: invalid key`);
  }
}

/** Daily deadline scan (spec 1.5 §6.2). One tenant's failure never stops the others. */
export async function runContractDeadlineScan(): Promise<void> {
  const db = getFirestore();
  const today = getTodayStr();
  const configs = await db.collection('app-config').get();
  for (const cfg of configs.docs) {
    const tenantId = cfg.id;
    try {
      const snap = await db.collection(ContractCollection)
        .where('tenants', 'array-contains', tenantId).where('isArchived', '==', false)
        .where('state', 'in', ['active', 'noticeGiven']).get();
      for (const doc of snap.docs) {
        // One malformed contract (e.g. an unparsable date) must not stop the rest of the tenant.
        try {
          // Firestore reads skip class defaults: merge over the model defaults so legacy docs are safe.
          const c = { ...new ContractModel(tenantId), ...(doc.data() as Partial<ContractModel>), okey: doc.id } as ContractModel;
          const { patch, events } = planContractScan(c, today);
          if (Object.keys(patch).length > 0) await doc.ref.update(patch);
          for (const e of events) {
            const { relatedKey, params } = scanEventTarget(doc.id, e);
            await emitEvent(e.event, tenantId, relatedKey, {
              personKey: c.responsible?.key ?? '', subjectName: c.name, params,
            });
          }
        } catch (e) {
          logger.error(`scanContractDeadlines: tenant=${tenantId} contract=${doc.id} failed`, e);
        }
      }
    } catch (e) {
      logger.error(`scanContractDeadlines: tenant=${tenantId} failed`, e);
    }
  }
}

/**
 * Keeps file access in step with the contract (spec 1.5 §5.3): a removed party loses file access. A replaced version
 * stays with the parties it was made for (spec 1.246), see `restampContractDocument`.
 */
export const onContractWritten = onDocumentWritten({ document: `${ContractCollection}/{id}`, region: REGION }, async (event) => {
  const before = event.data?.before.data();
  const after = event.data?.after.data();
  if (!needsRestamp(before, after) || !after) return;
  const db = getFirestore();
  const contractRef = db.collection(ContractCollection).doc(event.params.id);
  const { docs } = await db.collection(ContractDocumentCollection).where('contractKey', '==', event.params.id).get();
  const refs = docs.map((d) => d.ref);
  // signed after a newer version had taken the place of the sent file: both name it as their prior version
  const wasReplaced = (id: string, stored: DocData): boolean => (stored['signing'] as SigningInfo | undefined)?.state === 'filed' && !!stored['priorVersionKey']
    && docs.some((d) => d.id !== id && d.get('priorVersionKey') === stored['priorVersionKey']);
  let count = 0;
  for (let i = 0; i < refs.length; i += RESTAMP_CHUNK) {
    // Events can arrive late and in any order: the contract of now counts, not the one of the event.
    count += await db.runTransaction(async (tx) => {
      const [contract, ...files] = await tx.getAll(contractRef, ...refs.slice(i, i + RESTAMP_CHUNK));
      const current = contract.data();
      if (!current) return 0;
      const stored = files.filter((file) => file.exists);
      stored.forEach((file) => {
        const data = file.data() ?? {};
        tx.update(file.ref, { ...restampContractDocument(file.id, data, current, wasReplaced(file.id, data)) });
      });
      return stored.length;
    });
  }
  logger.info(`onContractWritten: restamped ${count} file(s) of contract ${event.params.id}`);
});

/** Step 1 of an upload (spec 1.5 §7.1): a short-lived V4 signed PUT URL into the private bucket and a fresh docKey. */
export const requestContractUpload = onSecureCall('requestContractUpload', CALLABLE, async (
  request: CallableRequest<{ contractKey?: string; fileName?: string; mimeType?: string; size?: number }>,
): Promise<{ docKey: string; uploadUrl: string }> => {
  const cf = 'requestContractUpload';
  const viewer = await loadViewer(request, cf);
  const { contractKey = '', fileName = '', mimeType = '', size = 0 } = request.data ?? {};
  await loadWritableContract(viewer, contractKey, cf);
  if (!ALLOWED_CONTRACT_MIME_TYPES.includes(mimeType)) throw new HttpsError('invalid-argument', `${cf}: file type not allowed`);
  if (!(typeof size === 'number' && size > 0 && size <= MAX_CONTRACT_FILE_BYTES)) throw new HttpsError('invalid-argument', `${cf}: file too large`);
  const docKey = getFirestore().collection(ContractDocumentCollection).doc().id;
  const path = filePath(viewer.tenantId, contractKey, docKey, String(fileName), cf);
  const [uploadUrl] = await privateBucket().file(path).getSignedUrl({
    version: 'v4', action: 'write', expires: Date.now() + UPLOAD_TTL_MS, contentType: mimeType,
  });
  return { docKey, uploadUrl };
});

/**
 * Step 2 of an upload (spec 1.5 §7.1): verifies the object, hashes it (SHA-256), writes the
 * contract-documents doc stamped like the contract, and appends or replaces the ContractDocumentRef.
 */
export const registerContractDocument = onSecureCall('registerContractDocument', CALLABLE, async (request: CallableRequest<{
  contractKey?: string; docKey?: string; fileName?: string; role?: string; title?: string; docState?: string; priorVersionKey?: string;
}>): Promise<{ ref: ContractDocumentRef }> => {
  const cf = 'registerContractDocument';
  const viewer = await loadViewer(request, cf);
  const d = request.data ?? {};
  const contractKey = String(d.contractKey ?? '');
  const docKey = String(d.docKey ?? '');
  const fileName = String(d.fileName ?? '');
  const { ref: contractRef, data: contractData } = await loadWritableContract(viewer, contractKey, cf);
  if (!DOC_ROLES.includes(d.role ?? '') || !DOC_STATES.includes(d.docState ?? '')) throw new HttpsError('invalid-argument', `${cf}: role/docState`);
  const path = filePath(viewer.tenantId, contractKey, docKey, fileName, cf);
  const title = String(d.title ?? '').slice(0, 120) || fileName;
  const newRef: ContractDocumentRef = {
    docKey, role: d.role as ContractDocumentRef['role'], title, docState: d.docState as ContractDocumentRef['docState'],
  };
  const db = getFirestore();
  const prior = String(d.priorVersionKey ?? '');
  const docRef = db.collection(ContractDocumentCollection).doc(docKey);
  const priorRef = prior ? db.collection(ContractDocumentCollection).doc(prior) : undefined;
  // Both are also checked in the transaction: another request may have changed them meanwhile.
  /** The stored entry when this file is already registered; its record is never written again. */
  const registeredRef = (stored: DocData | undefined, contract: DocData): ContractDocumentRef | undefined => {
    if (!stored) return undefined;
    if (stored['contractKey'] !== contractKey) throw new HttpsError('not-found', `${cf}: document not found`);
    return ((contract['documents'] as ContractDocumentRef[] | undefined) ?? []).find((ref) => ref.docKey === docKey) ?? newRef;
  };
  /** The prior version is signed, but could not be filed: it takes the signed file, and nothing else. */
  const openSignature = (priorData: DocData | undefined): SigningInfo | undefined => {
    const signing = priorData?.['signing'] as SigningInfo | undefined;
    return signing?.state === 'signed' && d.docState === 'signed' ? signing : undefined;
  };
  /** The version number of the new file. A signed scan that was uploaded by hand can be replaced, unless it belongs to a run. */
  const versionAfter = (priorData: DocData | undefined): string => {
    if (!prior) return '1';
    if (priorData?.['contractKey'] !== contractKey) throw new HttpsError('invalid-argument', `${cf}: prior version not in this contract`);
    const reason = signatureBlock(priorData['signing'] as SigningInfo | undefined);
    if (reason && !openSignature(priorData)) throw new HttpsError('failed-precondition', `${cf}: the prior version takes no new version`, { reason });
    return nextVersionOf(priorData);
  };
  /** Refuses a prior version that the dossier no longer lists: another file took its place, and there would be two newest ones. */
  const checkPriorListed = (contract: DocData): void => {
    const listed = (contract['documents'] as ContractDocumentRef[] | undefined) ?? [];
    if (!prior || listed.some((ref) => ref.docKey === prior)) return;
    throw new HttpsError('aborted', `${cf}: the file to replace was replaced meanwhile`, { reason: 'contract-changed' });
  };
  const known = registeredRef((await docRef.get()).data(), contractData);
  if (known) return { ref: known };
  versionAfter((await priorRef?.get())?.data());
  const file = privateBucket().file(path);
  const [exists] = await file.exists();
  if (!exists) throw new HttpsError('failed-precondition', `${cf}: upload missing`);
  const [meta] = await file.getMetadata();
  const mimeType = String(meta.contentType ?? '');
  const size = Number(meta.size ?? 0);
  // A signed PUT URL cannot cap the size; enforce type and size here and drop an offending object.
  if (!ALLOWED_CONTRACT_MIME_TYPES.includes(mimeType) || !(size > 0 && size <= MAX_CONTRACT_FILE_BYTES)) {
    await file.delete({ ignoreNotFound: true });
    throw new HttpsError('invalid-argument', `${cf}: file type or size not allowed`);
  }
  const hash = await new Promise<string>((resolve, reject) => {
    const h = createHash('sha256');
    file.createReadStream().on('data', (c) => h.update(c)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
  const today = getTodayStr();
  const ref = await db.runTransaction(async (tx) => {
    const fresh = (await tx.get(contractRef)).data();
    if (!fresh) throw new HttpsError('not-found', `${cf}: contract not found`);
    const registered = registeredRef((await tx.get(docRef)).data(), fresh);
    if (registered) return registered;
    checkPriorListed(fresh);
    const priorData = priorRef && (await tx.get(priorRef)).data();
    const version = versionAfter(priorData);
    const open = openSignature(priorData);
    const signing: SigningInfo | undefined = open && { ...open, state: 'filed' };
    const run = open && (await tx.get(db.collection(EsignCollection).doc(open.esignId))).data() as EsignRecord | undefined;
    // Access fields come from the strict-safe stamp of the contract as read INSIDE the transaction
    // (exactly as onContractWritten restamps them): a party removed or a confidentiality raised
    // since the pre-check read must not leak into the new file's access fields.
    const docData = buildContractDocument(
      { contractKey, title, path, mimeType, size, hash, authorKey: viewer.personKey, priorVersionKey: prior, version }, fresh, today);
    tx.create(docRef, { ...docData, ...(signing && { signing }) });
    if (priorRef && signing) tx.update(priorRef, { signing });
    // a run of another file says nothing about the day
    const ownRun = run?.sourceRef === `${CONTRACT_RUN_PREFIX}${prior}` ? run : {} as EsignRecord;
    tx.update(contractRef, {
      documents: upsertDocumentRef((fresh['documents'] as ContractDocumentRef[]) ?? [], { ...newRef, ...(signing && { sharedWithMembers: false }) }, prior),
      ...(open && activated(fresh, viewer.tenantId, lastSignatureDay({ ...ownRun, esignId: open.esignId }), today)),
    });
    return newRef;
  }).catch(async (error: unknown) => {
    // the prior version does not come back, so nobody can register this file any more; an equal request may have done so before
    if (isContractChanged(error)) {
      await docRef.get().then((known) => (known.exists ? undefined : file.delete({ ignoreNotFound: true })))
        .catch(() => logger.warn(`${cf}: could not remove the refused file ${docKey}`));
    }
    throw error;
  });
  logger.info(`${cf}: registered ${docKey} on contract ${contractKey} (tenant ${viewer.tenantId})`);
  return { ref };
});

/**
 * Signed, short-lived links to contract files (spec 1.5 §7.2), sibling of signFinanceDocuments.
 * §5.1 is evaluated per document; unreadable documents are silently left out.
 */
export const signContractDocuments = onSecureCall('signContractDocuments', { ...CALLABLE, secrets: [imgixPrivateToken] }, async (
  request: CallableRequest<{ documentKeys?: string[] }>,
): Promise<{ documents: { key: string; name: string; mimeType: string; size: number; url: string; thumbnailUrl: string }[] }> => {
  const cf = 'signContractDocuments';
  const viewer = await loadViewer(request, cf);
  const raw = Array.isArray(request.data?.documentKeys) ? request.data.documentKeys : [];
  const keys = [...new Set(raw.filter((k): k is string => typeof k === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(k)))].slice(0, 50);
  if (keys.length === 0) return { documents: [] };
  const db = getFirestore();
  const snaps = await db.getAll(...keys.map((k) => db.collection(ContractDocumentCollection).doc(k)));
  const expires = Date.now() + URL_TTL_MS;
  const readable = snaps.filter((s) => canReadContractData(viewer, s.data()) && s.get('fullPath'));
  const documents = await Promise.all(readable.map(async (s) => {
    const path = String(s.get('fullPath'));
    const name = String(s.get('title') || s.id);
    const mimeType = String(s.get('mimeType') ?? '');
    const [url] = await privateBucket().file(path).getSignedUrl({
      version: 'v4', action: 'read', expires, responseDisposition: `inline; filename="${name.replace(/[^\x20-\x7e]|"/g, '_')}"`,
    });
    const thumb = mimeType.startsWith('image/') || mimeType === 'application/pdf';
    const thumbnailUrl = thumb
      ? signImgixUrl(IMGIX_PRIVATE_HOST, imgixPrivateToken.value(), path,
        { w: 240, h: 240, fit: 'crop', crop: 'top', fm: 'jpg', expires: Math.floor(expires / 1000) })
      : '';
    return { key: s.id, name, mimeType, size: Number(s.get('size') ?? 0), url, thumbnailUrl };
  }));
  logger.info(`${cf}: signed ${documents.length}/${keys.length} for tenant ${viewer.tenantId}`);
  return { documents };
});

/**
 * Shares one dossier file with every member of the contract's tenant, or stops sharing it (spec 1.97 §5.2).
 * `documents[]` is server-owned (rules: contractServerFieldsUnchanged), hence a callable.
 */
export const setContractDocumentShared = onSecureCall('setContractDocumentShared', CALLABLE, async (
  request: CallableRequest<{ contractKey?: string; docKey?: string; shared?: boolean }>,
): Promise<{ documents: ContractDocumentRef[] }> => {
  const cf = 'setContractDocumentShared';
  const viewer = await loadViewer(request, cf);
  const { contractKey = '', docKey = '', shared } = request.data ?? {};
  if (typeof shared !== 'boolean') throw new HttpsError('invalid-argument', `${cf}: shared`);
  const { ref: contractRef } = await loadWritableContract(viewer, contractKey, cf);
  const documents = await getFirestore().runTransaction(async (tx) => {
    const fresh = (await tx.get(contractRef)).data();
    if (!fresh) throw new HttpsError('not-found', `${cf}: contract not found`);
    if (shared && !canShareContractDocument(fresh)) throw new HttpsError('failed-precondition', `${cf}: strictly confidential`);
    const refs = Array.isArray(fresh['documents']) ? (fresh['documents'] as ContractDocumentRef[]) : [];
    if (!refs.some((r) => r.docKey === docKey)) throw new HttpsError('not-found', `${cf}: document not in this contract`);
    const next = refs.map((r) => {
      if (r.docKey !== docKey) return r;
      const { sharedWithMembers: _drop, ...rest } = r;
      void _drop;
      return shared ? { ...rest, sharedWithMembers: true } : rest;
    });
    tx.update(contractRef, { documents: next });
    return next;
  });
  logger.info(`${cf}: ${docKey} on contract ${contractKey} shared=${shared} (tenant ${viewer.tenantId})`);
  return { documents };
});

/**
 * Signed links to the member-shared files of one contract (spec 1.97 §5.3) — the target of a
 * ButtonAction.ContractDocument button. Returns titles and URLs only, never contract data; every
 * refusal reads as not-found.
 */
export const openSharedContractDocument = onSecureCall('openSharedContractDocument', CALLABLE, async (
  request: CallableRequest<{ contractKey?: string }>,
): Promise<{ documents: { title: string; url: string }[] }> => {
  const cf = 'openSharedContractDocument';
  const viewer = await loadViewer(request, cf);
  const contractKey = String(request.data?.contractKey ?? '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(contractKey)) throw new HttpsError('invalid-argument', `${cf}: contractKey`);
  const db = getFirestore();
  const contract = (await db.collection(ContractCollection).doc(contractKey).get()).data();
  const refs = sharedDocumentRefs(viewer, contract);
  if (refs.length === 0) throw new HttpsError('not-found', `${cf}: nothing shared`);
  const snaps = await db.getAll(...refs.map((r) => db.collection(ContractDocumentCollection).doc(r.docKey)));
  const expires = Date.now() + URL_TTL_MS;
  const documents = (await Promise.all(refs.map(async (r, i) => {
    const snap = snaps[i];
    const path = String(snap.get('fullPath') ?? '');
    if (!snap.exists || snap.get('contractKey') !== contractKey || !path) return undefined;
    const title = r.title || String(snap.get('title') || r.docKey);
    const [url] = await privateBucket().file(path).getSignedUrl({
      version: 'v4', action: 'read', expires, responseDisposition: `inline; filename="${title.replace(/[^\x20-\x7e]|"/g, '_')}"`,
    });
    return { title, url };
  }))).filter((d): d is { title: string; url: string } => !!d);
  if (documents.length === 0) throw new HttpsError('not-found', `${cf}: nothing shared`);
  logger.info(`${cf}: signed ${documents.length} for contract ${contractKey} (tenant ${viewer.tenantId})`);
  return { documents };
});

export { requestContract } from './request-contract';
export { getContractRequestStatus } from './contract-request-status';
