// apps/functions/src/vault/vault-callable.ts
//
// The `vault` router callable (spec 1.196 §9.1, rulings R2, R17, R18, R21). Every op refuses an impersonation
// session and works only inside the caller's own tenant (`users/{uid}.tenants[0]`, never request data).
// - fileUrl          a member gets a 5-min signed PUT (≤ 25 MB) or GET URL of one encrypted file
// - endHandover      a member other than the outgoing holder confirms the handover (6.4)
// - recoveryShare    retired (§15.3): refused with «update the app»; its job moved into replaceBackupKey
// - deleteFile       a member deletes one encrypted file of the vault (R24(3)), path-confined
// - replaceBackupKey a trustee replaces the backup key, proven by the old key and signed by the caller as dealer
//                    (§15.1), either finishing a trustee change (§15.2) or renewing after a recovery (§15.3)
// - proposeTrusteeChange an admin who is a trustee proposes a new trustee list (§15.2)
// - pendingMembers  a member learns which members have no usable share (6.2); shares stay unreadable to others
// No op ever receives key material: shares are ciphertext, and nothing here logs them.
import { getFirestore, type DocumentSnapshot } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { CallableRequest, HttpsError } from 'firebase-functions/v2/https';
import {
  TrusteeShareSubcollection, UserCollection, UserKeysCollection, VAULT_RECOVERY_SHARE_ID, VaultBackupKeyCollection, VaultBackupKeyModel,
  VaultCollection, VaultRecoveryCollection, VaultRecoveryModel, VaultShareSubcollection, VaultTrusteeChangeCollection, VaultTrusteeChangeModel,
} from '@okr/shared-models';
import { addDuration, DateFormat, zurichStoreDateTime } from '@okr/shared-util-core';
import { checkAppCheckToken } from '@okr/shared-util-functions';
import {
  appendLeavers, endHandover, pendingMembersOf, trusteeChangeIsOpen, VAULT_TRUSTEE_CHANGE_DAYS, type VaultPendingMember, type VaultShareStamp,
} from '@okr/security-vault-util';

import { isImpersonated } from '../_shared/impersonation';
import { privateBucket } from '../_storage/private-bucket';
import { toVault } from './vault-membership';
import { NOTICE, sendVaultNotice } from './vault-notify';
import {
  deleteFileRefusal, droppedVaultKeys, endHandoverRefusal, pendingMembersRefusal, fileUrlRefusal, shareSignatureValid, isDocKey, parseNewBackupKey, parseShare, parseTrusteeShare,
  proposeTrusteeChangeRefusal, recoveryRenewalRefusal, replaceBackupKeyRefusal, replacementDoc, replacementSignatureRefusal, trusteeChangeDoneRefusal,
  TRUSTEE_CHANGE_TTL_MS, VAULT_FILE_CONTENT_TYPE, VAULT_FILE_MAX_BYTES, VAULT_FILE_URL_TTL_MS, vaultFilePath, type ParsedShare, type Refusal, type VaultCaller,
} from './vault.decide';

import { onSecureCall } from '../_shared/secure-call';
const CF_NAME = 'vault';
const REGION = 'europe-west6';
/** One batch / transaction holds at most 500 writes; the backup key, 2 × 10 trustee shares and the rest. */
const MAX_RECOVERY_SHARES = 450;
/** Sanity bound on a proposed trustee list before the real check (2 … 10, R19) refuses it with its own message. */
const MAX_PROPOSED_TRUSTEES_INPUT = 20;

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
  droppedRecoveryShares?: unknown;
  proof?: unknown;
  dealerSignature?: unknown;
  changeKey?: unknown;
  recovery?: unknown;
  newTrusteePersonKeys?: unknown;
  newThreshold?: unknown;
}

function fail(r: Refusal | undefined, op: string, caller?: VaultCaller): void {
  if (!r) return;
  logger.warn(`${CF_NAME}.${op}: refused (${r.code}: ${r.message})${caller?.personKey ? ` for ${caller.personKey}` : ''}`);
  throw new HttpsError(r.code, r.message);
}

const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** The caller from the token and `users/{uid}` — never from request data. */
async function callerOf(request: CallableRequest): Promise<VaultCaller> {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'user must be authenticated.');
  const impersonated = isImpersonated({ impersonatedBy: request.auth?.token?.['impersonatedBy'] });
  if (impersonated) return { impersonated, isAdmin: false, tenantId: '', personKey: '' };
  const user = (await getFirestore().collection(UserCollection).doc(uid).get()).data();
  const tenants = Array.isArray(user?.['tenants']) ? (user['tenants'] as unknown[]) : [];
  return {
    impersonated,
    // role claims are never minted: the admin role lives on users/{uid}.roles
    isAdmin: record(user?.['roles'])['admin'] === true,
    tenantId: typeof tenants[0] === 'string' ? tenants[0] : '',
    personKey: typeof user?.['personKey'] === 'string' ? user['personKey'] : '',
  };
}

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
    ...(s.previousKeys ? { previousKeys: s.previousKeys } : {}),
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
    const now = zurichStoreDateTime();
    tx.update(ref, {
      memberPersonKeys: e.memberPersonKeys,
      handoverFrom: '',
      handoverUntil: '',
      needsRotation: v.needsRotation || existing.length > 0,
      // §15.4 (F7): the outgoing holder whose share goes is a leaver
      leavers: appendLeavers(v.leavers, existing.map((s) => s.id), v.keyEpoch, now),
      updatedAt: now,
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

const toRecovery = (snap: DocumentSnapshot): VaultRecoveryModel | undefined =>
  snap.exists ? Object.assign(new VaultRecoveryModel(''), snap.data(), { okey: snap.id }) : undefined;
const toChange = (snap: DocumentSnapshot): VaultTrusteeChangeModel | undefined =>
  snap.exists ? Object.assign(new VaultTrusteeChangeModel(''), snap.data(), { okey: snap.id }) : undefined;

/** What a replacement finishes: a trustee change (§15.2) or a recovery (§15.3); exactly one. */
type ReplacementMode =
  | { kind: 'change'; changeKey: string }
  | { kind: 'recovery'; recoveryKey: string; share: ParsedShare | undefined };

function replacementModeOf(data: VaultRequest): ReplacementMode | undefined {
  const hasChange = data.changeKey !== undefined && data.changeKey !== null;
  const hasRecovery = data.recovery !== undefined && data.recovery !== null;
  if (hasChange === hasRecovery) return undefined;
  if (hasChange) return isDocKey(data.changeKey) ? { kind: 'change', changeKey: data.changeKey } : undefined;
  const r = record(data.recovery);
  return isDocKey(r['recoveryKey']) ? { kind: 'recovery', recoveryKey: r['recoveryKey'], share: parseShare(r['share']) } : undefined;
}

/**
 * Replaces the tenant's backup key (§7.3, §15): proven by the OLD key and signed by the caller as dealer over one
 * document (F2). It either finishes the caller's open trustee change (`changeKey`, marked done) or renews the key
 * after the caller's recovery (`recovery`: the target's share is written and the request closed) — in the same
 * transaction, so the recovery stays open when the renewal fails.
 */
async function replaceBackupKeyOp(caller: VaultCaller, data: VaultRequest): Promise<{ ok: true; vaults: number }> {
  if (caller.impersonated) fail({ code: 'failed-precondition', message: 'impersonated' }, 'replaceBackupKey');
  if (!caller.tenantId || !caller.personKey) fail({ code: 'permission-denied', message: 'no person linked to this account' }, 'replaceBackupKey');
  const mode = replacementModeOf(data);
  if (!mode) fail({ code: 'invalid-argument', message: 'exactly one of changeKey or recovery is required' }, 'replaceBackupKey', caller);
  const m = mode as ReplacementMode;
  const db = getFirestore();
  const tenantId = caller.tenantId;
  const backupRef = db.collection(VaultBackupKeyCollection).doc(tenantId);
  const next = parseNewBackupKey(data.newBackupKey);
  const trusteeShares = record(data.trusteeShares);
  const recoveryShares = record(data.recoveryShares);
  const droppedInput = Array.isArray(data.droppedRecoveryShares) ? data.droppedRecoveryShares.length : 0;
  if (Object.keys(recoveryShares).length + droppedInput > MAX_RECOVERY_SHARES) fail({ code: 'invalid-argument', message: 'too many vaults for one change' }, 'replaceBackupKey', caller);
  const signingKey = await signingKeyOf(caller.personKey);

  const result = await db.runTransaction(async (tx) => {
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
    // what the replacement finishes, read before any write
    const changeRef = m.kind === 'change' ? db.collection(VaultTrusteeChangeCollection).doc(m.changeKey) : undefined;
    const changeSnap = changeRef ? await tx.get(changeRef) : undefined;
    const recRef = m.kind === 'recovery' ? db.collection(VaultRecoveryCollection).doc(m.recoveryKey) : undefined;
    const recSnap = recRef ? await tx.get(recRef) : undefined;
    const recovery = recSnap ? toRecovery(recSnap) : undefined;
    const targetVaultRef = isDocKey(recovery?.vaultKey) ? db.collection(VaultCollection).doc(recovery.vaultKey) : undefined;
    const targetVault = targetVaultRef ? toVault(await tx.get(targetVaultRef)) : undefined;

    fail(replaceBackupKeyRefusal({
      caller, old, next, trusteeShares, recoveryShares, vaultsWithRecovery, droppedRecoveryShares: data.droppedRecoveryShares,
      keepVaultKey: m.kind === 'recovery' ? recovery?.vaultKey : undefined,
    }), 'replaceBackupKey', caller);
    // §15.3 skip-and-drop: checked above (one per vault with a share, never the recovered vault)
    const dropped = droppedVaultKeys(data.droppedRecoveryShares) ?? [];
    const o = old as VaultBackupKeyModel;
    const n = next as NonNullable<typeof next>;
    const nowMs = Date.now();
    if (m.kind === 'change') {
      const change = changeSnap ? toChange(changeSnap) : undefined;
      fail(trusteeChangeDoneRefusal({ caller, change, changeCreatedMs: changeSnap?.createTime?.toMillis() ?? Number.NaN, nowMs, old: o, next: n }), 'replaceBackupKey', caller);
    } else {
      fail(recoveryRenewalRefusal({
        caller, recovery, recoveryCreatedMs: recSnap?.createTime?.toMillis() ?? Number.NaN, nowMs, old: o, next: n, vault: targetVault, share: m.share,
      }), 'replaceBackupKey', caller);
    }
    if (oldTrustees.size + n.trusteePersonKeys.length + vaultsWithRecovery.size + dropped.length + 3 > 500) {
      fail({ code: 'invalid-argument', message: 'too many writes for one change' }, 'replaceBackupKey', caller);
    }

    // F2: one document, the caller as dealer; the OLD backup key proves it, the caller's signing key signs it
    const doc = replacementDoc(tenantId, n, caller.personKey);
    const dealerSignature = typeof data.dealerSignature === 'string' ? data.dealerSignature : '';
    fail(await replacementSignatureRefusal({
      oldPublicKey: o.publicKey, dealerSigningKey: signingKey, doc, proof: typeof data.proof === 'string' ? data.proof : '', dealerSignature,
    }), 'replaceBackupKey', caller);

    // §15.3: the recovered member's share is signed by the caller, as members will check
    let targetShare: { ref: FirebaseFirestore.DocumentReference; share: ParsedShare; tenants: string[]; target: string } | undefined;
    if (m.kind === 'recovery') {
      const r = recovery as VaultRecoveryModel;
      const v = targetVault as NonNullable<typeof targetVault>;
      const s = m.share as ParsedShare;
      const signed = await shareSignatureValid(signingKey, { tenantId, vaultKey: v.okey, recipientPersonKey: r.targetPersonKey, keyEpoch: v.keyEpoch }, s);
      if (!signed) fail({ code: 'invalid-argument', message: 'share signature does not verify' }, 'replaceBackupKey', caller);
      targetShare = { ref: (targetVaultRef as NonNullable<typeof targetVaultRef>).collection(VaultShareSubcollection).doc(r.targetPersonKey), share: s, tenants: v.tenants, target: r.targetPersonKey };
    }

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
      dealerSignature,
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
    // A dropped share is deleted and the vault flagged for rotation: its next member to open it rotates, which writes a
    // fresh `_recovery` share to the new key. needsRotation (not just hasRecoveryShare: false) keeps the creator's
    // first-key path of an epoch-1 vault closed (rules creatorFirstKeyOk, R37) and replaces a key a bad share may name.
    for (const vaultKey of dropped) {
      const vaultRef = db.collection(VaultCollection).doc(vaultKey);
      tx.delete(vaultRef.collection(VaultShareSubcollection).doc(VAULT_RECOVERY_SHARE_ID));
      tx.update(vaultRef, { hasRecoveryShare: false, needsRotation: true });
    }
    if (changeRef) {
      tx.update(changeRef, { state: 'done', completedAt: now, newBackupKeyId: n.backupKeyId });
    }
    if (targetShare && recRef) {
      tx.set(targetShare.ref, shareDoc(targetShare.share, caller.personKey, targetShare.tenants));
      tx.update(recRef, { state: 'done' });
    }
    const droppedMembers = vaultDocs.docs.filter((d) => dropped.includes(d.id)).flatMap((d) => (d.get('memberPersonKeys') as string[] | undefined) ?? []);
    return { vaults: shares.size, dropped, droppedMembers, oldTrustees: o.trusteePersonKeys ?? [], newTrustees: n.trusteePersonKeys, target: targetShare?.target };
  });
  const what = m.kind === 'change' ? `trustee change ${m.changeKey} done` : `renewed after recovery ${m.recoveryKey} (share for ${result.target ?? ''})`;
  logger.info(`${CF_NAME}.replaceBackupKey: tenant ${tenantId}: backup key replaced by ${caller.personKey}, ${what}, ${result.vaults} recovery share(s) re-wrapped${result.dropped.length ? `, dropped: ${result.dropped.join(', ')}` : ''}`);
  const recipients = [...new Set([...result.oldTrustees, ...result.newTrustees])];
  if (m.kind === 'change') {
    await sendVaultNotice(recipients, tenantId, NOTICE.trusteeChangeDone, `vaultTrusteeChange:${m.changeKey}`, `${CF_NAME}.replaceBackupKey`);
  } else {
    await sendVaultNotice(recipients, tenantId, NOTICE.backupKeyRenewed, `vaultRecovery:${m.recoveryKey}`, `${CF_NAME}.replaceBackupKey`);
  }
  if (result.dropped.length > 0) {
    const ruleKey = m.kind === 'change' ? `vaultTrusteeChange:${m.changeKey}:dropped` : `vaultRecovery:${m.recoveryKey}:dropped`;
    await sendVaultNotice(result.droppedMembers, tenantId, NOTICE.recoveryShareDropped, ruleKey, `${CF_NAME}.replaceBackupKey`);
  }
  return { ok: true, vaults: result.vaults };
}

/**
 * §15.2: an admin who is a current trustee proposes a new trustee list and threshold. One open change per tenant;
 * every new trustee needs vault keys. The change doc is function-only (rules deny create); old ∪ new trustees are told.
 */
async function proposeTrusteeChangeOp(caller: VaultCaller, data: VaultRequest): Promise<{ changeKey: string }> {
  if (caller.impersonated) fail({ code: 'failed-precondition', message: 'impersonated' }, 'proposeTrusteeChange');
  const keys = data.newTrusteePersonKeys;
  if (!Array.isArray(keys) || keys.length > MAX_PROPOSED_TRUSTEES_INPUT || !keys.every(isDocKey) || typeof data.newThreshold !== 'number') {
    fail({ code: 'invalid-argument', message: 'newTrusteePersonKeys and newThreshold are required' }, 'proposeTrusteeChange', caller);
  }
  const trustees = keys as string[];
  const threshold = data.newThreshold as number;
  const db = getFirestore();
  const tenantId = caller.tenantId;
  const changeRef = db.collection(VaultTrusteeChangeCollection).doc();

  const oldTrustees = await db.runTransaction(async (tx) => {
    const backupSnap = tenantId ? await tx.get(db.collection(VaultBackupKeyCollection).doc(tenantId)) : undefined;
    const current = backupSnap?.exists ? Object.assign(new VaultBackupKeyModel(''), backupSnap.data(), { okey: backupSnap.id }) : undefined;
    const open = tenantId
      ? await tx.get(db.collection(VaultTrusteeChangeCollection).where('tenants', 'array-contains', tenantId).where('state', '==', 'open'))
      : undefined;
    const now = zurichStoreDateTime();
    const nowMs = Date.now();
    const openChange = (open?.docs ?? []).some((d) => {
      const c = toChange(d);
      const createdMs = d.createTime?.toMillis() ?? Number.NaN;
      return !!c && trusteeChangeIsOpen(c, now) && Number.isFinite(createdMs) && nowMs - createdMs < TRUSTEE_CHANGE_TTL_MS;
    });
    const keySnaps = trustees.length > 0 ? await tx.getAll(...trustees.map((k) => db.collection(UserKeysCollection).doc(k))) : [];
    const missingKeys = trustees.filter((_, i) => !keySnaps[i]?.exists);
    fail(proposeTrusteeChangeRefusal({ caller, current, trustees, threshold, openChange, missingKeys }), 'proposeTrusteeChange', caller);
    const c = current as VaultBackupKeyModel;
    tx.create(changeRef, {
      tenants: [tenantId],
      isArchived: false,
      proposedBy: caller.personKey,
      oldBackupKeyId: c.backupKeyId,
      newTrusteePersonKeys: trustees,
      newThreshold: threshold,
      approvals: [],
      state: 'open',
      createdAt: now,
      expiresAt: addDuration(now, { days: VAULT_TRUSTEE_CHANGE_DAYS }, DateFormat.StoreDateTime),
      completedAt: '',
      newBackupKeyId: '',
    });
    return c.trusteePersonKeys ?? [];
  });
  logger.info(`${CF_NAME}.proposeTrusteeChange: tenant ${tenantId}: change ${changeRef.id} proposed by ${caller.personKey}`);
  await sendVaultNotice([...new Set([...oldTrustees, ...trustees])], tenantId, NOTICE.trusteeChangeProposed, `vaultTrusteeChange:${changeRef.id}`, `${CF_NAME}.proposeTrusteeChange`);
  return { changeKey: changeRef.id };
}

// ---------------------------------------------------------------------------------------------

export const vault = onSecureCall('vault',
  { region: REGION, enforceAppCheck: true, cors: true },
  async (request) => {
    checkAppCheckToken(request, CF_NAME);
    const data = (request.data ?? {}) as VaultRequest;
    const caller = await callerOf(request);
    switch (data.op) {
      case 'fileUrl': return fileUrl(caller, data);
      case 'deleteFile': return deleteFileOp(caller, data);
      case 'endHandover': return endHandoverOp(caller, data);
      // §15.3: a recovery closes only with the renewal of the backup key, in replaceBackupKey
      case 'recoveryShare': throw new HttpsError('failed-precondition', 'update the app');
      case 'replaceBackupKey': return replaceBackupKeyOp(caller, data);
      case 'proposeTrusteeChange': return proposeTrusteeChangeOp(caller, data);
      case 'pendingMembers': return pendingMembersOp(caller, data);
      default: throw new HttpsError('invalid-argument', 'unknown op');
    }
  },
);
