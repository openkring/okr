// apps/functions/src/vault/vault-callable.ts
//
// The `vault` router callable (spec 1.196 §9.1, rulings R2, R17, R18, R21). Every op refuses an impersonation
// session and works only inside the caller's own tenant (`users/{uid}.tenants[0]`, never request data).
// - fileUrl          a member gets a 5-min signed PUT (≤ 25 MB) or GET URL of one encrypted file
// - endHandover      a member other than the outgoing holder confirms the handover (6.4)
// - recoveryShare    the requesting trustee writes the target's share and closes the recovery (7.2 step 4)
// - deleteFile       a member deletes one encrypted file of the vault (R24(3)), path-confined
// - replaceBackupKey a trustee replaces the backup key and its trustee list (7.3), proven by the old key
// - pendingMembers  a member learns which members have no usable share (6.2); shares stay unreadable to others
// No op ever receives key material: shares are ciphertext, and nothing here logs them.
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { CallableRequest, HttpsError, onCall } from 'firebase-functions/v2/https';
import {
  TrusteeShareSubcollection, UserCollection, UserKeysCollection, VAULT_RECOVERY_SHARE_ID, VaultBackupKeyCollection, VaultBackupKeyModel,
  VaultCollection, VaultRecoveryCollection, VaultRecoveryModel, VaultShareSubcollection,
} from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import { checkAppCheckToken } from '@okr/shared-util-functions';
import { endHandover, pendingMembersOf, verifyBackupKeyProof, type VaultPendingMember, type VaultShareStamp } from '@okr/security-vault-util';

import { isImpersonated } from '../_shared/impersonation';
import { privateBucket } from '../_storage/private-bucket';
import { toVault } from './vault-membership';
import {
  deleteFileRefusal, endHandoverRefusal, pendingMembersRefusal, fileUrlRefusal, shareSignatureValid, isDocKey, parseNewBackupKey, parseShare, parseTrusteeShare, recoveryShareRefusal, replaceBackupKeyRefusal,
  VAULT_FILE_CONTENT_TYPE, VAULT_FILE_MAX_BYTES, VAULT_FILE_URL_TTL_MS, vaultFilePath, type ParsedShare, type Refusal, type VaultCaller,
} from './vault.decide';

const CF_NAME = 'vault';
const REGION = 'europe-west6';
/** One batch / transaction holds at most 500 writes; the backup key, 2 × 10 trustee shares and the rest. */
const MAX_RECOVERY_SHARES = 450;

interface VaultRequest {
  op?: unknown;
  vaultKey?: unknown;
  fileId?: unknown;
  mode?: unknown;
  size?: unknown;
  recoveryKey?: unknown;
  share?: unknown;
  newBackupKey?: unknown;
  trusteeShares?: unknown;
  recoveryShares?: unknown;
  proof?: unknown;
}

function fail(r: Refusal | undefined, op: string, caller?: VaultCaller): void {
  if (!r) return;
  logger.warn(`${CF_NAME}.${op}: refused (${r.code}: ${r.message})${caller?.personKey ? ` for ${caller.personKey}` : ''}`);
  throw new HttpsError(r.code, r.message);
}

/** The caller from the token and `users/{uid}` — never from request data. */
async function callerOf(request: CallableRequest): Promise<VaultCaller> {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'user must be authenticated.');
  const impersonated = isImpersonated({ impersonatedBy: request.auth?.token?.['impersonatedBy'] });
  if (impersonated) return { impersonated, tenantId: '', personKey: '' };
  const user = (await getFirestore().collection(UserCollection).doc(uid).get()).data();
  const tenants = Array.isArray(user?.['tenants']) ? (user['tenants'] as unknown[]) : [];
  return {
    impersonated,
    tenantId: typeof tenants[0] === 'string' ? tenants[0] : '',
    personKey: typeof user?.['personKey'] === 'string' ? user['personKey'] : '',
  };
}

const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

async function signingKeyOf(personKey: string): Promise<JsonWebKey | undefined> {
  const d = (await getFirestore().collection(UserKeysCollection).doc(personKey).get()).data();
  const k = d?.['signingPublicKey'];
  return k && typeof k === 'object' ? (k as JsonWebKey) : undefined;
}

function shareDoc(s: ParsedShare, grantedBy: string, tenants: string[]): Record<string, unknown> {
  return {
    wrapped: s.wrapped,
    keyEpoch: s.keyEpoch,
    grantedBy,
    signature: s.signature,
    ...(s.backupKeyId ? { backupKeyId: s.backupKeyId } : {}),
    tenants,
    isArchived: false,
  };
}

// ---------------------------------------------------------------------------------------------

/** The caller's own share doc in a vault (C1: confirmed member = share at the current keyEpoch); undefined = none. */
async function callerShareOf(caller: VaultCaller, vaultKey: unknown): Promise<Record<string, unknown> | undefined> {
  if (!caller.personKey || !isDocKey(vaultKey)) return undefined;
  const s = await getFirestore().collection(VaultCollection).doc(vaultKey).collection(VaultShareSubcollection).doc(caller.personKey).get();
  return s.exists ? s.data() : undefined;
}

async function fileUrl(caller: VaultCaller, data: VaultRequest): Promise<{ url: string; expiresAt: string; headers?: Record<string, string> }> {
  const vault = isDocKey(data.vaultKey) ? toVault(await getFirestore().collection(VaultCollection).doc(data.vaultKey).get()) : undefined;
  // a PUT writes into the vault: only a confirmed member (C1); a GET stays with every member
  const share = data.mode === 'put' ? await callerShareOf(caller, data.vaultKey) : undefined;
  fail(fileUrlRefusal(caller, data, vault, share), 'fileUrl', caller);
  const path = vaultFilePath(caller.tenantId, data.vaultKey as string, data.fileId as string);
  const expires = Date.now() + VAULT_FILE_URL_TTL_MS;
  const file = privateBucket().file(path);
  if (data.mode === 'put') {
    const headers = { 'Content-Type': VAULT_FILE_CONTENT_TYPE, 'x-goog-content-length-range': `0,${VAULT_FILE_MAX_BYTES}` };
    const [url] = await file.getSignedUrl({
      version: 'v4', action: 'write', expires, contentType: VAULT_FILE_CONTENT_TYPE,
      extensionHeaders: { 'x-goog-content-length-range': headers['x-goog-content-length-range'] },
    });
    return { url, expiresAt: new Date(expires).toISOString(), headers };
  }
  const [url] = await file.getSignedUrl({ version: 'v4', action: 'read', expires });
  return { url, expiresAt: new Date(expires).toISOString() };
}

/** Deletes `tenant/{t}/vault/{v}/{fileId}` in the private bucket — never anything outside that vault's folder. */
async function deleteFileOp(caller: VaultCaller, data: VaultRequest): Promise<{ ok: true }> {
  const vault = isDocKey(data.vaultKey) ? toVault(await getFirestore().collection(VaultCollection).doc(data.vaultKey).get()) : undefined;
  fail(deleteFileRefusal(caller, data, vault, await callerShareOf(caller, data.vaultKey)), 'deleteFile', caller);
  const path = vaultFilePath(caller.tenantId, data.vaultKey as string, data.fileId as string);
  await privateBucket().file(path).delete({ ignoreNotFound: true });
  logger.info(`${CF_NAME}.deleteFile: vault ${String(data.vaultKey)}: file ${String(data.fileId)} deleted by ${caller.personKey}`);
  return { ok: true };
}

async function endHandoverOp(caller: VaultCaller, data: VaultRequest): Promise<{ ok: true }> {
  if (caller.impersonated) fail({ code: 'failed-precondition', message: 'impersonated' }, 'endHandover');
  if (!isDocKey(data.vaultKey)) fail({ code: 'invalid-argument', message: 'vaultKey is required' }, 'endHandover', caller);
  const db = getFirestore();
  const ref = db.collection(VaultCollection).doc(data.vaultKey as string);
  const outgoing = await db.runTransaction(async (tx) => {
    const vault = toVault(await tx.get(ref));
    const mine = caller.personKey ? await tx.get(ref.collection(VaultShareSubcollection).doc(caller.personKey)) : undefined;
    const share = mine?.exists ? mine.data() : undefined;
    fail(endHandoverRefusal(caller, vault, share), 'endHandover', caller);
    const v = vault as NonNullable<typeof vault>;
    // the share must really come from its granter (members can write shares themselves, R23)
    const granter = String(share?.['grantedBy']);
    const granterKeys = (await tx.get(db.collection(UserKeysCollection).doc(granter))).data();
    const granterKey = granterKeys?.['signingPublicKey'] && typeof granterKeys['signingPublicKey'] === 'object' ? (granterKeys['signingPublicKey'] as JsonWebKey) : undefined;
    const signed = await shareSignatureValid(granterKey, { tenantId: v.tenants[0] ?? '', vaultKey: v.okey, recipientPersonKey: caller.personKey, keyEpoch: v.keyEpoch }, share);
    if (!signed) fail({ code: 'permission-denied', message: 'share signature does not verify' }, 'endHandover', caller);
    const e = endHandover(v, 'confirmed');
    const shareRefs = e.deleteShares.map((k) => ref.collection(VaultShareSubcollection).doc(k));
    const shares = shareRefs.length > 0 ? await tx.getAll(...shareRefs) : [];
    const existing = shares.filter((s) => s.exists);
    tx.update(ref, {
      memberPersonKeys: e.memberPersonKeys,
      handoverFrom: '',
      handoverUntil: '',
      needsRotation: v.needsRotation || existing.length > 0,
      updatedAt: zurichStoreDateTime(),
    });
    for (const s of existing) tx.delete(s.ref);
    return v.handoverFrom;
  });
  logger.info(`${CF_NAME}.endHandover: vault ${String(data.vaultKey)}: handover of ${outgoing} confirmed by ${caller.personKey}`);
  return { ok: true };
}

/**
 * Members without a usable share (§6.2): none at the current keyEpoch, or one written before their keys
 * were replaced. The rules let a member read only their own share, so the confirming member asks here;
 * the answer holds person keys and timestamps only, never a share.
 */
async function pendingMembersOp(caller: VaultCaller, data: VaultRequest): Promise<{ pending: VaultPendingMember[] }> {
  const db = getFirestore();
  const ref = isDocKey(data.vaultKey) ? db.collection(VaultCollection).doc(data.vaultKey) : undefined;
  const vault = ref ? toVault(await ref.get()) : undefined;
  fail(pendingMembersRefusal(caller, data, vault), 'pendingMembers', caller);
  const v = vault as NonNullable<typeof vault>;
  const members = [...new Set(v.memberPersonKeys ?? [])];
  if (members.length === 0 || !ref) return { pending: [] };
  const [shareSnaps, keySnaps] = await Promise.all([
    db.getAll(...members.map((k) => ref.collection(VaultShareSubcollection).doc(k))),
    db.getAll(...members.map((k) => db.collection(UserKeysCollection).doc(k))),
  ]);
  const shares: Record<string, VaultShareStamp | undefined> = {};
  const replaced: Record<string, string | undefined> = {};
  members.forEach((k, i) => {
    const s = shareSnaps[i];
    if (s.exists) shares[k] = { keyEpoch: Number(s.get('keyEpoch')), at: zurichStoreDateTime((s.updateTime ?? s.createTime)?.toDate() ?? new Date(0)) };
    const r = keySnaps[i].exists ? keySnaps[i].get('keysReplacedAt') : '';
    replaced[k] = typeof r === 'string' ? r : '';
  });
  return { pending: pendingMembersOf(v, shares, replaced) };
}

async function recoveryShareOp(caller: VaultCaller, data: VaultRequest): Promise<{ ok: true }> {
  if (caller.impersonated) fail({ code: 'failed-precondition', message: 'impersonated' }, 'recoveryShare');
  if (!isDocKey(data.recoveryKey)) fail({ code: 'invalid-argument', message: 'recoveryKey is required' }, 'recoveryShare', caller);
  const db = getFirestore();
  const recRef = db.collection(VaultRecoveryCollection).doc(data.recoveryKey as string);
  const share = parseShare(data.share);
  const signingKey = caller.personKey ? await signingKeyOf(caller.personKey) : undefined;

  const result = await db.runTransaction(async (tx) => {
    const recSnap = await tx.get(recRef);
    const recovery = recSnap.exists ? Object.assign(new VaultRecoveryModel(''), recSnap.data(), { okey: recSnap.id }) : undefined;
    const tenantId = recovery?.tenants?.[0] ?? '';
    const backupSnap = tenantId ? await tx.get(db.collection(VaultBackupKeyCollection).doc(tenantId)) : undefined;
    const backup = backupSnap?.exists ? Object.assign(new VaultBackupKeyModel(''), backupSnap.data(), { okey: backupSnap.id }) : undefined;
    const vaultRef = isDocKey(recovery?.vaultKey) ? db.collection(VaultCollection).doc(recovery.vaultKey) : undefined;
    const vault = vaultRef ? toVault(await tx.get(vaultRef)) : undefined;
    fail(recoveryShareRefusal({
      caller, recovery, recoveryCreatedMs: recSnap.createTime?.toMillis() ?? Number.NaN, nowMs: Date.now(), backup, vault, share,
    }), 'recoveryShare', caller);
    const r = recovery as VaultRecoveryModel;
    const v = vault as NonNullable<typeof vault>;
    const s = share as ParsedShare;
    const signed = await shareSignatureValid(signingKey, { tenantId, vaultKey: v.okey, recipientPersonKey: r.targetPersonKey, keyEpoch: v.keyEpoch }, s);
    if (!signed) fail({ code: 'invalid-argument', message: 'share signature does not verify' }, 'recoveryShare', caller);
    tx.set((vaultRef as NonNullable<typeof vaultRef>).collection(VaultShareSubcollection).doc(r.targetPersonKey), shareDoc(s, caller.personKey, v.tenants));
    tx.update(recRef, { state: 'done' });
    return { vaultKey: v.okey, target: r.targetPersonKey };
  });
  logger.info(`${CF_NAME}.recoveryShare: recovery ${String(data.recoveryKey)} done — share for ${result.target} in vault ${result.vaultKey} written by ${caller.personKey}`);
  return { ok: true };
}

async function replaceBackupKeyOp(caller: VaultCaller, data: VaultRequest): Promise<{ ok: true; vaults: number }> {
  if (caller.impersonated) fail({ code: 'failed-precondition', message: 'impersonated' }, 'replaceBackupKey');
  if (!caller.tenantId || !caller.personKey) fail({ code: 'permission-denied', message: 'no person linked to this account' }, 'replaceBackupKey');
  const db = getFirestore();
  const tenantId = caller.tenantId;
  const backupRef = db.collection(VaultBackupKeyCollection).doc(tenantId);
  const next = parseNewBackupKey(data.newBackupKey);
  const trusteeShares = record(data.trusteeShares);
  const recoveryShares = record(data.recoveryShares);
  if (Object.keys(recoveryShares).length > MAX_RECOVERY_SHARES) fail({ code: 'invalid-argument', message: 'too many vaults for one change' }, 'replaceBackupKey', caller);
  const signingKey = await signingKeyOf(caller.personKey);

  const vaults = await db.runTransaction(async (tx) => {
    const oldSnap = await tx.get(backupRef);
    const old = oldSnap.exists ? Object.assign(new VaultBackupKeyModel(''), oldSnap.data(), { okey: oldSnap.id }) : undefined;
    const vaultDocs = await tx.get(db.collection(VaultCollection).where('tenants', 'array-contains', tenantId));
    const recRefs = vaultDocs.docs.map((d) => d.ref.collection(VaultShareSubcollection).doc(VAULT_RECOVERY_SHARE_ID));
    const recSnaps = recRefs.length > 0 ? await tx.getAll(...recRefs) : [];
    const vaultsWithRecovery = new Map<string, number>();
    recSnaps.forEach((s, i) => {
      if (s.exists) vaultsWithRecovery.set(vaultDocs.docs[i].id, Number(s.get('keyEpoch')));
    });
    const oldTrustees = await tx.get(backupRef.collection(TrusteeShareSubcollection));
    fail(replaceBackupKeyRefusal({ caller, old, next, trusteeShares, recoveryShares, vaultsWithRecovery }), 'replaceBackupKey', caller);
    const o = old as VaultBackupKeyModel;
    const n = next as NonNullable<typeof next>;
    if (oldTrustees.size + n.trusteePersonKeys.length + vaultsWithRecovery.size + 1 > 500) {
      fail({ code: 'invalid-argument', message: 'too many writes for one change' }, 'replaceBackupKey', caller);
    }

    // proof of possession of the OLD backup key over the new document
    const proofOk = typeof data.proof === 'string'
      && await verifyBackupKeyProof(o.publicKey, { tenantId, backupKeyId: n.backupKeyId, publicKey: n.publicKey, threshold: n.threshold, trusteePersonKeys: n.trusteePersonKeys }, data.proof);
    if (!proofOk) fail({ code: 'permission-denied', message: 'proof does not verify with the current backup key' }, 'replaceBackupKey', caller);

    // every re-wrapped recovery share is signed by the caller (the new dealer), as members will check
    const shares = new Map<string, ParsedShare>();
    for (const [vaultKey, raw] of Object.entries(recoveryShares)) {
      const s = parseShare(raw, true) as ParsedShare;
      const ok = await shareSignatureValid(signingKey, { tenantId, vaultKey, recipientPersonKey: VAULT_RECOVERY_SHARE_ID, keyEpoch: s.keyEpoch, backupKeyId: s.backupKeyId }, s);
      if (!ok) fail({ code: 'invalid-argument', message: 'recovery share signature does not verify' }, 'replaceBackupKey', caller);
      shares.set(vaultKey, s);
    }

    const now = zurichStoreDateTime();
    tx.set(backupRef, {
      backupKeyId: n.backupKeyId,
      publicKey: n.publicKey,
      threshold: n.threshold,
      trusteePersonKeys: n.trusteePersonKeys,
      dealerPersonKey: caller.personKey,
      tenants: [tenantId],
      isArchived: false,
      createdAt: o.createdAt ?? now,
      updatedAt: now,
    });
    for (const d of oldTrustees.docs) {
      if (!n.trusteePersonKeys.includes(d.id)) tx.delete(d.ref);
    }
    for (const k of n.trusteePersonKeys) {
      const t = parseTrusteeShare(trusteeShares[k]) as NonNullable<ReturnType<typeof parseTrusteeShare>>;
      tx.set(backupRef.collection(TrusteeShareSubcollection).doc(k), { ...t, tenants: [tenantId], isArchived: false });
    }
    for (const [vaultKey, s] of shares) {
      tx.set(db.collection(VaultCollection).doc(vaultKey).collection(VaultShareSubcollection).doc(VAULT_RECOVERY_SHARE_ID), shareDoc(s, caller.personKey, [tenantId]));
    }
    return shares.size;
  });
  logger.info(`${CF_NAME}.replaceBackupKey: tenant ${tenantId}: backup key replaced by ${caller.personKey}, ${vaults} recovery share(s) re-wrapped`);
  return { ok: true, vaults };
}

// ---------------------------------------------------------------------------------------------

export const vault = onCall(
  { region: REGION, enforceAppCheck: true, cors: true },
  async (request) => {
    checkAppCheckToken(request, CF_NAME);
    const data = (request.data ?? {}) as VaultRequest;
    const caller = await callerOf(request);
    switch (data.op) {
      case 'fileUrl': return fileUrl(caller, data);
      case 'deleteFile': return deleteFileOp(caller, data);
      case 'endHandover': return endHandoverOp(caller, data);
      case 'recoveryShare': return recoveryShareOp(caller, data);
      case 'replaceBackupKey': return replaceBackupKeyOp(caller, data);
      case 'pendingMembers': return pendingMembersOp(caller, data);
      default: throw new HttpsError('invalid-argument', 'unknown op');
    }
  },
);
