import { UserKeysModel, VaultBackupKeyModel, VaultModel, VaultRecoveryModel, VaultShareModel } from '@okr/shared-models';
import { addDuration, DateFormat } from '@okr/shared-util-core';
import type { UserKeysService, VaultRecoveryDoc, VaultService } from '@okr/security-vault-data-access';
import {
  combineBackupKey, createBackupKey, grantShare, openRecoveryApproval, openRecoveryShare, openTrusteeShare, recoveryApprovers, recoveryIsOpen, recoveryTargetRefusal,
  releaseShareTo, reshareBackupKey, signBackupKeyProof, trusteeSelectionRefusal, VAULT_RECOVERY_DAYS, type UnlockedKeyset,
} from '@okr/security-vault-util';

import { VaultRefusal } from './vault-error';

/**
 * Backup key, recovery and trustee change (spec 1.196 §7). Plain async functions the VaultStore runs with
 * its unlocked keyset; they never touch store state. The rebuilt backup private key exists only as a local
 * variable inside {@link completeRecoveryRequest} / {@link replaceTrustees} and is dropped when they return;
 * every raw Shamir part and every vault key is zeroed in `finally`.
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
}

const publicKeysOf = (k: UserKeysModel) => ({ identity: k.identityPublicKey, signing: k.signingPublicKey });

/** A failed read is never «does not exist»: it refuses with 'offline'. */
async function strict<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch {
    throw new VaultRefusal('offline');
  }
}

const keysOf = (ctx: VaultBackupContext, personKeys: string[]) => strict(ctx.userKeysService.of(personKeys));

/** The tenant's backup key, with me as one of its trustees — else 'notTrustee'. */
async function myBackupKey(ctx: VaultBackupContext): Promise<VaultBackupKeyModel> {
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
  await ctx.vaultService.createBackupKey(b, material.trusteeShares);
  return b;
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
 * checked against the dealer's signing key (`dealerPersonKey`) and re-wrapped to the requester, signed.
 */
export async function approveRecoveryRequest(ctx: VaultBackupContext, requestKey: string, spokeInPerson: boolean): Promise<void> {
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
  if (!myShare || myShare.backupKeyId !== backup.backupKeyId || !keys[backup.dealerPersonKey]) throw new VaultRefusal('broken');
  const requester = keys[rec.requestedBy];
  if (!requester) throw new VaultRefusal('memberNoKeys');
  const approval = await releaseShareTo({
    myShare, me: ctx.keyset, myPersonKey: ctx.me, requester: publicKeysOf(requester),
    dealerSigningKey: keys[backup.dealerPersonKey].signingPublicKey, tenantId: ctx.tenantId, requestKey,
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
    parts.push(await openTrusteeShare({ myShare, me: ctx.keyset, myPersonKey: ctx.me, dealerSigningKey: dealer.signingPublicKey, tenantId: ctx.tenantId }));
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
    vaultKey = await openRecoveryShare({
      share: recShare, backupPrivate, granterSigningKey: granter.signingPublicKey, tenantId: ctx.tenantId,
      vaultDocKey: vault.okey, expectedEpoch: vault.keyEpoch, backupKeyId: backup.backupKeyId,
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

/**
 * «Treuhänder ändern» (§7.3, R18): the `t` parts come from one of my open requests that enough trustees
 * approved (`sourceRequestKey`). My device rebuilds the OLD backup key, deals a NEW one to the new list,
 * re-wraps every vault's recovery share (each checked against its own granter's key) and proves possession
 * of the old key with a signature over the new key doc. The `replaceBackupKey` op writes it all in one
 * transaction; the source request is withdrawn afterwards. The old private key is forgotten on return.
 * @returns the number of recovery shares moved
 */
export async function replaceTrustees(ctx: VaultBackupContext, newTrustees: string[], threshold: number, sourceRequestKey: string): Promise<number> {
  if (trusteeSelectionRefusal(newTrustees, threshold)) throw new VaultRefusal('trustees');
  const rec = await openRequest(ctx, sourceRequestKey);
  if (rec.requestedBy !== ctx.me) throw new VaultRefusal('failed');
  const backup = await myBackupKey(ctx);
  const vaults: VaultModel[] = await strict(ctx.vaultService.tenantVaultsStrict(ctx.tenantId));
  const shares = await strict(Promise.all(vaults.map((v) => ctx.vaultService.recoveryShareStrict(v.okey))));
  ctx.check();
  const existing: { vaultDocKey: string; share: VaultShareModel }[] = [];
  vaults.forEach((v, i) => {
    const sh = shares[i];
    if (sh) existing.push({ vaultDocKey: v.okey, share: sh });
  });
  if (existing.some((e) => e.share.backupKeyId !== backup.backupKeyId)) throw new VaultRefusal('conflict');
  const keys = await keysOf(ctx, [...rebuildSigners(rec, backup), ...newTrustees, ...existing.map((e) => e.share.grantedBy)]);
  ctx.check();
  if (newTrustees.some((k) => !keys[k])) throw new VaultRefusal('trusteeNoKeys');
  if (existing.some((e) => !keys[e.share.grantedBy])) throw new VaultRefusal('broken');
  let oldPrivate: CryptoKey | undefined = await rebuildBackupKey(ctx, rec, backup, keys);
  try {
    const { next, rewrapped } = await reshareBackupKey({
      oldPrivate, oldPublicKey: backup.publicKey, oldBackupKeyId: backup.backupKeyId,
      recoveryShares: existing.map((e) => ({ ...e, expectedEpoch: e.share.keyEpoch, granterSigningKey: keys[e.share.grantedBy].signingPublicKey })),
      newTrustees: newTrustees.map((k) => ({ personKey: k, publicKeys: publicKeysOf(keys[k]) })),
      threshold, dealer: ctx.keyset, dealerPersonKey: ctx.me, tenantId: ctx.tenantId,
    });
    const newBackupKey = { backupKeyId: next.backupKeyId, publicKey: next.publicKey, threshold, trusteePersonKeys: [...newTrustees] };
    const proof = await signBackupKeyProof(oldPrivate, { tenantId: ctx.tenantId, ...newBackupKey });
    oldPrivate = undefined;
    ctx.check();
    const r = await ctx.vaultService.replaceBackupKey({
      newBackupKey, trusteeShares: next.trusteeShares, recoveryShares: Object.fromEntries(rewrapped.map((x) => [x.vaultDocKey, x.share])), proof,
    });
    // the source request's approvals belong to the old key now; withdraw it (a removed trustee cannot: it expires)
    await ctx.vaultService.cancelRecovery(sourceRequestKey).catch(() => undefined);
    return r?.vaults ?? rewrapped.length;
  } finally {
    oldPrivate = undefined;
  }
}
