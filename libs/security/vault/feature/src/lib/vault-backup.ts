import { UserKeysModel, VaultBackupKeyModel, VaultRecoveryModel } from '@okr/shared-models';
import { addDuration, DateFormat, getTodayStr } from '@okr/shared-util-core';
import type { UserKeysService, VaultRecoveryDoc, VaultService } from '@okr/security-vault-data-access';
import {
  backupKeyDocOf, backupKeyTrust, combineBackupKey, createBackupKey, signBackupKeyDoc, verifyTrusteeShares, type BackupKeyTrust, fingerprint, grantShare, keysReplacedSince, recoveryRequesterNewKeys, openRecoveryApproval, openRecoveryShare, openTrusteeShare, recoveryApprovers, recoveryIsOpen,
  recoveryTargetRefusal, releaseShareTo, trusteeSelectionRefusal, VAULT_RECOVERY_DAYS, vaultKeyOpensAnItem, type UnlockedKeyset,
} from '@okr/security-vault-util';

import { VaultRefusal } from './vault-error';

/**
 * Backup key and recovery (spec 1.196 §7.1–7.2). Plain async functions the VaultStore runs with its unlocked
 * keyset; they never touch store state. The rebuilt backup private key exists only as a local variable inside
 * {@link completeRecoveryRequest} and is dropped when it returns; every raw Shamir part and every vault key is
 * zeroed in `finally`. A trustee change (§7.3) has no flow here (R29): its core is `replaceBackupKeyFromParts`
 * in the util lib, kept for the dedicated ceremony.
 *
 * R28 — a signer replaced their account keys: signatures are always checked first. Only when one fails AND
 * the signer's `keysReplacedAt` is later than the signed document does the flow fall back to confirming the
 * key itself: trustee parts by the backup public key (combineBackupKey), a `_recovery` share by an item it
 * must authenticate. The share models carry no date, so the trustee shares use `backup.createdAt` (written in
 * the same batch) and the `_recovery` share `vault.createdAt` (a lower bound: the share is never older).
 */
export interface VaultBackupContext {
  vaultService: VaultService;
  userKeysService: UserKeysService;
  keyset: UnlockedKeyset;
  me: string;
  tenantId: string;
  /** StoreDateTime now */
  now: () => string;
  /** throws VaultSuperseded when a lock or a person change overtook the flow; called after every await */
  check: () => void;
  /** whether I am an admin right now (the re-sign of §15.1 is for the dealer while admin) */
  isAdmin: boolean;
}

export const publicKeysOf = (k: UserKeysModel) => ({ identity: k.identityPublicKey, signing: k.signingPublicKey });

/** A failed read is never «does not exist»: it refuses with 'offline'. */
export async function strict<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch {
    throw new VaultRefusal('offline');
  }
}

/** The `userKeys` of these persons (each read once), strict. */
export const keysOf = (ctx: VaultBackupContext, personKeys: string[]) => strict(ctx.userKeysService.of([...new Set(personKeys)]));

/** A stored backup key and how far it can be trusted (§15.1); `usable` is undefined when there is none or it is invalid. */
export interface CheckedBackupKey {
  backup: VaultBackupKeyModel | undefined;
  trust: BackupKeyTrust | undefined;
  usable: VaultBackupKeyModel | undefined;
}

/**
 * §15.1: checks the dealer signature of a backup key before anything is wrapped to it or a trustee share of it is
 * opened. 'verified' and 'unsigned' (dealt before §15.1) are usable, 'invalid' counts as «no backup key». The
 * dealer's signing key is read from `userKeys/{dealerPersonKey}` only — never from the document or the caller
 * (M2). A failed read rejects: it must not decide anything.
 */
export async function checkBackupKey(userKeysService: UserKeysService, backup: VaultBackupKeyModel | undefined): Promise<CheckedBackupKey> {
  if (!backup) return { backup, trust: undefined, usable: undefined };
  const dealerKey = backup.dealerPersonKey;
  const dealer = backup.dealerSignature && dealerKey ? (await userKeysService.of([dealerKey]))[dealerKey] : undefined;
  const trust = await backupKeyTrust(backup, dealer);
  return { backup, trust, usable: trust === 'invalid' ? undefined : backup };
}

/**
 * The tenant's backup key, with me as one of its trustees — else 'notTrustee'. Its dealer signature is NOT required
 * here (§15.1 ruling): recovery request, approval and completion never wrap anything to its public key, and a
 * rebuild is anchored by combineBackupKey's public-key match — parts that do not rebuild the stored key fail
 * 'verify'. Only wrapping a `_recovery` share needs a usable key (see the store's readUsableBackupKey).
 */
export async function myBackupKey(ctx: VaultBackupContext): Promise<VaultBackupKeyModel> {
  const backup = await strict(ctx.vaultService.readBackupKey(ctx.tenantId));
  ctx.check();
  if (!backup || !(backup.trusteePersonKeys ?? []).includes(ctx.me)) throw new VaultRefusal('notTrustee');
  return backup;
}

/**
 * The admin's device is the dealer (§7.1): a fresh backup keypair, its private scalar split with Shamir into
 * one part per trustee (wrapped to the trustee's identity key, signed by me), the key doc and the trustee
 * shares written in one batch. The private key never leaves `createBackupKey`.
 */
export async function dealBackupKey(ctx: VaultBackupContext, trustees: string[], threshold: number): Promise<VaultBackupKeyModel> {
  if (trusteeSelectionRefusal(trustees, threshold)) throw new VaultRefusal('trustees');
  const [existing, keys] = await Promise.all([strict(ctx.vaultService.readBackupKey(ctx.tenantId)), keysOf(ctx, trustees)]);
  ctx.check();
  if (existing) throw new VaultRefusal('backupExists');
  if (trustees.some((k) => !keys[k])) throw new VaultRefusal('trusteeNoKeys');
  const material = await createBackupKey({
    trustees: trustees.map((k) => ({ personKey: k, publicKeys: publicKeysOf(keys[k]) })),
    threshold, dealer: ctx.keyset, dealerPersonKey: ctx.me, tenantId: ctx.tenantId,
  });
  ctx.check();
  const b = new VaultBackupKeyModel(ctx.tenantId);
  b.okey = ctx.tenantId;
  b.backupKeyId = material.backupKeyId;
  b.publicKey = material.publicKey;
  b.threshold = threshold;
  b.trusteePersonKeys = [...trustees];
  b.dealerPersonKey = ctx.me;
  b.dealerSignature = material.dealerSignature;
  await ctx.vaultService.createBackupKey(b, material.trusteeShares);
  return b;
}

/**
 * §15.1: the dealer re-signs a backup key dealt before signatures existed — only the stored `dealerPersonKey`,
 * only while admin ('notDealer', refused before any trustee share is read). Before signing, the stored trustee
 * shares must belong to exactly this key (M1: one share per stored trustee, no other, each of the stored
 * `backupKeyId`) and every one must verify under the dealer's key from `userKeys/{dealerPersonKey}` (M2) —
 * else 'broken', nothing written. The fresh signature is checked against that same key before it is written,
 * so a device holding outdated keys can never store a signature every client would reject.
 * @returns the backup key as now stored, with its signature
 */
export async function resignBackupKey(ctx: VaultBackupContext): Promise<VaultBackupKeyModel> {
  const backup = await strict(ctx.vaultService.readBackupKey(ctx.tenantId));
  ctx.check();
  if (!backup) throw new VaultRefusal('failed');
  if (backup.dealerPersonKey !== ctx.me || !ctx.isAdmin) throw new VaultRefusal('notDealer');
  if (backup.dealerSignature) {
    // already signed: nothing to write — the rules allow it only while dealerSignature is empty. A signature the
    // dealer's replaced keys no longer check ('unsigned', R28(b)) is renewed by the next trustee change, not here.
    const { trust } = await strict(checkBackupKey(ctx.userKeysService, backup));
    if (trust !== 'verified') throw new VaultRefusal(trust === 'invalid' ? 'backupInvalid' : 'failed');
    ctx.check();
    return backup;
  }
  const [shares, keys] = await Promise.all([strict(ctx.vaultService.trusteeSharesStrict(ctx.tenantId)), keysOf(ctx, [ctx.me])]);
  ctx.check();
  const dealer = keys[ctx.me];
  if (!dealer) throw new VaultRefusal('broken');
  const trustees = backup.trusteePersonKeys ?? [];
  const ids = Object.keys(shares);
  const sameSet = trustees.length > 0 && ids.length === trustees.length && new Set(trustees).size === trustees.length && trustees.every((k) => k in shares);
  if (!sameSet || Object.values(shares).some((sh) => sh.backupKeyId !== backup.backupKeyId)) throw new VaultRefusal('broken');
  if (!(await verifyTrusteeShares({ shares, dealerSigningKey: dealer.signingPublicKey, tenantId: ctx.tenantId }))) throw new VaultRefusal('broken');
  ctx.check();
  const signature = await signBackupKeyDoc(ctx.keyset, backupKeyDocOf(backup));
  if ((await backupKeyTrust({ ...backup, dealerSignature: signature }, dealer)) !== 'verified') throw new VaultRefusal('broken');
  ctx.check();
  await ctx.vaultService.resignBackupKey(ctx.tenantId, signature);
  return { ...backup, dealerSignature: signature };
}

/**
 * «Tresor wiederherstellen» (§7.2 step 1–2): a trustee opens a request for one vault and its target — the
 * owner of a personal vault, a current member of an office vault. The vault must hold a recovery share of
 * the current backup key, and the target must have account keys to receive the share.
 */
export async function openRecoveryRequest(ctx: VaultBackupContext, vaultKey: string, targetPersonKey: string): Promise<string> {
  const backup = await myBackupKey(ctx);
  const [vault, recShare] = await Promise.all([strict(ctx.vaultService.readVault(vaultKey)), strict(ctx.vaultService.recoveryShareStrict(vaultKey))]);
  ctx.check();
  if (!vault) throw new VaultRefusal('failed');
  const refusal = recoveryTargetRefusal(vault, targetPersonKey);
  if (refusal) throw new VaultRefusal(refusal);
  if (!recShare || recShare.backupKeyId !== backup.backupKeyId) throw new VaultRefusal('noRecoveryShare');
  const keys = await keysOf(ctx, [targetPersonKey]);
  ctx.check();
  if (!keys[targetPersonKey]) throw new VaultRefusal('memberNoKeys');
  const now = ctx.now();
  const r = new VaultRecoveryModel(ctx.tenantId);
  r.vaultKey = vaultKey;
  r.targetPersonKey = targetPersonKey;
  r.requestedBy = ctx.me;
  r.createdAt = now;
  r.expiresAt = addDuration(now, { days: VAULT_RECOVERY_DAYS }, DateFormat.StoreDateTime);
  return ctx.vaultService.createRecovery(r);
}

/** The request, open and not expired — else 'recoveryClosed'. */
async function openRequest(ctx: VaultBackupContext, requestKey: string): Promise<VaultRecoveryDoc> {
  const rec = await strict(ctx.vaultService.readRecovery(requestKey));
  ctx.check();
  if (!rec || !recoveryIsOpen(rec, ctx.now())) throw new VaultRefusal('recoveryClosed');
  return rec;
}

/**
 * A trustee approves (§7.2 step 3): never their own request, once, and for a personal vault only after
 * «Ich habe mit der Person gesprochen» — all refused before anything is written. Their trustee share is
 * checked against the dealer's signing key (`dealerPersonKey`) and re-wrapped to the requester, signed. I6: when the requester's keys are new
 * (recoveryRequesterNewKeys) the approval needs `compared` («Ich habe den Code verglichen»); and when the dialog
 * showed a fingerprint (`shownFingerprint`), the requester's fresh keys must still have exactly that one — else
 * 'conflict' (the keys changed while the dialog was open). New keys without a shown fingerprint: 'noFingerprint'.
 */
export async function approveRecoveryRequest(
  ctx: VaultBackupContext, requestKey: string, spokeInPerson: boolean, compared = false, shownFingerprint?: string,
): Promise<void> {
  const rec = await openRequest(ctx, requestKey);
  if (rec.requestedBy === ctx.me) throw new VaultRefusal('ownRequest');
  if ((rec.approvals ?? []).some((a) => a.trusteePersonKey === ctx.me)) throw new VaultRefusal('alreadyApproved');
  const backup = await myBackupKey(ctx);
  const vault = await strict(ctx.vaultService.readVault(rec.vaultKey));
  ctx.check();
  if (!vault) throw new VaultRefusal('failed');
  const refusal = recoveryTargetRefusal(vault, rec.targetPersonKey);
  if (refusal) throw new VaultRefusal(refusal);
  if (vault.ownerKind === 'person' && !spokeInPerson) throw new VaultRefusal('spokeInPerson');
  const [myShare, keys] = await Promise.all([
    strict(ctx.vaultService.myTrusteeShare(ctx.tenantId, ctx.me)),
    keysOf(ctx, [backup.dealerPersonKey, rec.requestedBy]),
  ]);
  ctx.check();
  const dealer = keys[backup.dealerPersonKey];
  if (!myShare || myShare.backupKeyId !== backup.backupKeyId || !dealer) throw new VaultRefusal('broken');
  const requester = keys[rec.requestedBy];
  if (!requester) throw new VaultRefusal('memberNoKeys');
  const newKeys = recoveryRequesterNewKeys(requester, rec.createdAt, getTodayStr(DateFormat.StoreDate));
  if (newKeys && !compared) throw new VaultRefusal('noFingerprint');
  // what was compared must be what gets the part: refuse keys that changed since the dialog showed them
  if (newKeys || shownFingerprint !== undefined) {
    const fp = await fingerprint(rec.requestedBy, requester.identityPublicKey, requester.signingPublicKey);
    ctx.check();
    if (fp !== shownFingerprint) throw new VaultRefusal(shownFingerprint === undefined ? 'noFingerprint' : 'conflict');
  }
  const approval = await releaseShareTo({
    myShare, me: ctx.keyset, myPersonKey: ctx.me, requester: publicKeysOf(requester),
    dealerSigningKey: dealer.signingPublicKey, tenantId: ctx.tenantId, requestKey,
    dealerKeysReplaced: keysReplacedSince(dealer, backup.createdAt),
  });
  ctx.check();
  await ctx.vaultService.appendApproval(requestKey, approval);
}

/**
 * Rebuilds the backup private key from my own trustee share and `threshold - 1` approvals of my request. Each
 * approval is opened with ITS trustee's signing key, my share with the dealer's; an approval that does not
 * verify is skipped. Every raw part is zeroed before this returns.
 */
async function rebuildBackupKey(ctx: VaultBackupContext, rec: VaultRecoveryDoc, backup: VaultBackupKeyModel, keys: Record<string, UserKeysModel>): Promise<CryptoKey> {
  const need = backup.threshold - 1;
  const approvers = recoveryApprovers(rec, backup.trusteePersonKeys ?? []).filter((k) => k !== ctx.me);
  if (approvers.length < need) throw new VaultRefusal('notEnoughApprovals');
  const myShare = await strict(ctx.vaultService.myTrusteeShare(ctx.tenantId, ctx.me));
  ctx.check();
  const dealer = keys[backup.dealerPersonKey];
  if (!myShare || myShare.backupKeyId !== backup.backupKeyId || !dealer) throw new VaultRefusal('broken');
  const parts: Uint8Array[] = [];
  try {
    parts.push(await openTrusteeShare({
      myShare, me: ctx.keyset, myPersonKey: ctx.me, dealerSigningKey: dealer.signingPublicKey, tenantId: ctx.tenantId,
      dealerKeysReplaced: keysReplacedSince(dealer, backup.createdAt),
    }));
    for (const k of approvers) {
      if (parts.length > need) break;
      const approval = rec.approvals.find((a) => a.trusteePersonKey === k);
      const trustee = keys[k];
      if (!approval || !trustee) continue;
      try {
        parts.push(await openRecoveryApproval({ approval, me: ctx.keyset, requestKey: rec.okey, tenantId: ctx.tenantId, trusteeSigningKey: trustee.signingPublicKey }));
      } catch {
        // a forged or garbled approval: the next one may still do
      }
    }
    if (parts.length <= need) throw new VaultRefusal('notEnoughApprovals');
    ctx.check();
    // the public-key match is what makes unsigned parts (R28(b)) safe: a wrong reconstruction fails 'verify'
    return await combineBackupKey({ shares: parts, publicKey: backup.publicKey });
  } finally {
    for (const p of parts) p.fill(0);
  }
}

/** Everyone whose signing key a rebuild needs: the dealer and the approving trustees. */
const rebuildSigners = (rec: VaultRecoveryDoc, backup: VaultBackupKeyModel) => [backup.dealerPersonKey, ...(rec.approvals ?? []).map((a) => a.trusteePersonKey)];

/**
 * §7.2 step 4: with enough approvals my device rebuilds the backup private key in memory, opens the vault's
 * recovery share (checked against ITS granter's signing key, `grantedBy`), seals a share for the target
 * signed by me and hands it to the `recoveryShare` op, which writes it and closes the request (R17). The
 * backup key and the vault key are local to this call and forgotten when it returns.
 */
export async function completeRecoveryRequest(ctx: VaultBackupContext, requestKey: string): Promise<void> {
  const rec = await openRequest(ctx, requestKey);
  if (rec.requestedBy !== ctx.me) throw new VaultRefusal('failed');
  const backup = await myBackupKey(ctx);
  const [vault, recShare] = await Promise.all([strict(ctx.vaultService.readVault(rec.vaultKey)), strict(ctx.vaultService.recoveryShareStrict(rec.vaultKey))]);
  ctx.check();
  if (!vault) throw new VaultRefusal('failed');
  const refusal = recoveryTargetRefusal(vault, rec.targetPersonKey);
  if (refusal) throw new VaultRefusal(refusal);
  if (!recShare || recShare.backupKeyId !== backup.backupKeyId) throw new VaultRefusal('noRecoveryShare');
  if (recShare.keyEpoch !== vault.keyEpoch) throw new VaultRefusal('conflict');
  const keys = await keysOf(ctx, [...rebuildSigners(rec, backup), recShare.grantedBy, rec.targetPersonKey]);
  ctx.check();
  const target = keys[rec.targetPersonKey];
  if (!target) throw new VaultRefusal('memberNoKeys');
  const granter = keys[recShare.grantedBy];
  if (!granter) throw new VaultRefusal('broken');
  let backupPrivate: CryptoKey | undefined = await rebuildBackupKey(ctx, rec, backup, keys);
  let vaultKey: Uint8Array | undefined;
  try {
    const itemCtx = { tenantId: ctx.tenantId, vaultDocKey: vault.okey, keyEpoch: vault.keyEpoch };
    // decided from the vault doc, never by catching a denied read (R30)
    const requesterIsMember = (vault.memberPersonKeys ?? []).includes(ctx.me);
    vaultKey = await openRecoveryShare({
      share: recShare, backupPrivate, granterSigningKey: granter.signingPublicKey, tenantId: ctx.tenantId,
      vaultDocKey: vault.okey, expectedEpoch: vault.keyEpoch, backupKeyId: backup.backupKeyId,
      // R28(a): only when the granter replaced their keys after the vault existed. A member requester confirms
      // the key against an item; a failed read confirms nothing.
      // R30: a requester who is not a member cannot read items (rules), so the share is accepted unconfirmed.
      // Only members can write `_recovery` (pinned to the current backupKeyId, rewritten by rotation) and
      // members already hold the key: a bogus share can only deny service — the target sees `broken` on open.
      confirmUnsigned: keysReplacedSince(granter, vault.createdAt)
        ? requesterIsMember
          ? async (k) => {
              const items = await ctx.vaultService.itemsStrict(vault.okey).catch(() => undefined);
              return !!items && vaultKeyOpensAnItem(k, items, itemCtx);
            }
          : async () => true
        : undefined,
    });
    backupPrivate = undefined; // not needed any more
    ctx.check();
    const share = await grantShare({
      vaultKey, granter: ctx.keyset, granterPersonKey: ctx.me, tenantId: ctx.tenantId, vaultDocKey: vault.okey,
      keyEpoch: vault.keyEpoch, recipient: publicKeysOf(target), recipientPersonKey: rec.targetPersonKey,
    });
    ctx.check();
    await ctx.vaultService.writeRecoveredShare(requestKey, share);
  } finally {
    vaultKey?.fill(0);
    backupPrivate = undefined;
  }
}
