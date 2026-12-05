import { UserKeysModel, VaultBackupKeyModel, VaultRecoveryModel } from '@okr/shared-models';
import { addDuration, DateFormat } from '@okr/shared-util-core';
import type { UserKeysService, VaultRecoveryDoc, VaultService } from '@okr/security-vault-data-access';
import {
  backupKeyDocOf, backupKeyTrust, checkedRecoveryApprovers, combineBackupKey, createBackupKey, signBackupKeyDoc, verifyTrusteeShares, type BackupKeyTrust, fingerprint, grantShare, keysReplacedSince, recoveryRequesterNewKeys, openRecoveryApproval, openRecoveryShare, openTrusteeShare, recoveryIsOpen,
  recoveryTargetRefusal, releaseShareTo, replaceBackupKeyWith, trusteeSelectionRefusal, VAULT_RECOVERY_DAYS, vaultKeyOpensAnItem, VaultCryptoError, VaultRecoveryShareError,
  type RecoveryShareInput, type UnlockedKeyset,
} from '@okr/security-vault-util';

import { isDenied, mapOpRefusal, VaultRefusal } from './vault-error';
import type { VaultError } from './vault.store';

/**
 * Backup key and recovery (spec 1.196 §7.1–7.2). Plain async functions the VaultStore runs with its unlocked
 * keyset; they never touch store state. The rebuilt backup private key exists only as a local variable inside
 * {@link completeRecoveryRequest} and is dropped once the renewal (§15.3) is built from it; every raw Shamir part and
 * every vault key is zeroed in `finally`. The trustee change (§15.2) is the ceremony in vault-trustee-ceremony.ts.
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

/**
 * One person's `userKeys`, strict, except that a denied read counts as «no keys»: the doc was detached from my tenant
 * (tenant exit) — like an erased person's deleted doc, nothing to check a signature with. Any other failure rejects.
 */
async function readableKeysOf(userKeysService: UserKeysService, personKey: string): Promise<UserKeysModel | undefined> {
  try {
    return (await userKeysService.of([personKey]))[personKey];
  } catch (e) {
    if (isDenied(e)) return undefined;
    throw e;
  }
}

/** A stored backup key and how far it can be trusted (§15.1); `usable` is undefined when there is none or it is invalid. */
export interface CheckedBackupKey {
  backup: VaultBackupKeyModel | undefined;
  trust: BackupKeyTrust | undefined;
  usable: VaultBackupKeyModel | undefined;
}

/**
 * §15.1: checks the dealer signature of a backup key before anything is wrapped to it. 'verified' and 'unsigned' (dealt before §15.1, no signature at all) are usable for wrapping; 'invalid' (a
 * signature that does not verify, also when the dealer replaced their keys) counts as «no backup key» for wrapping only. The
 * dealer's signing key is read from `userKeys/{dealerPersonKey}` only — never from the document or the caller
 * (M2). A failed read rejects: it must not decide anything — except a DENIED read: the dealer's keys were detached
 * from the tenant on their exit, which is final, so it counts like deleted keys (erasure): 'invalid', fail closed.
 */
export async function checkBackupKey(userKeysService: UserKeysService, backup: VaultBackupKeyModel | undefined): Promise<CheckedBackupKey> {
  if (!backup) return { backup, trust: undefined, usable: undefined };
  const dealerKey = backup.dealerPersonKey;
  const dealer = backup.dealerSignature && dealerKey ? await readableKeysOf(userKeysService, dealerKey) : undefined;
  const trust = await backupKeyTrust(backup, dealer);
  return { backup, trust, usable: trust === 'invalid' ? undefined : backup };
}

/**
 * §15.1, the one rule for wrapping: the backup key a vault key may be wrapped to (`_recovery` share) — none when its
 * dealer signature is invalid. Every wrap site of the store decides through this.
 */
export const wrapTarget = (checked: CheckedBackupKey): VaultBackupKeyModel | undefined => checked.usable;

/**
 * The tenant's backup key, with me as one of its trustees — else 'notTrustee'. Its dealer signature is NOT checked
 * here (§15.1): requesting and approving a recovery never wrap anything to its public key, and a rebuild is anchored
 * by combineBackupKey's public-key match — parts that do not rebuild the stored key fail 'verify'. Wrapping a
 * `_recovery` share needs a usable key (the store's readUsableBackupKey); completing a recovery additionally needs a
 * 'verified' one (completeRecoveryRequest refuses 'backupUnverified').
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
    // dealer's replaced keys no longer check is 'invalid' and is renewed by the trustee-change ceremony, not here.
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
 * checked against the dealer's signing key (`dealerPersonKey`) and re-wrapped to the requester, signed.
 * I6 / F13: for a personal vault and whenever the requester's keys are new (recoveryRequesterNewKeys) the approval
 * needs `compared` («Ich habe den Code verglichen») — else 'noFingerprint'; and when the dialog showed a fingerprint
 * (`shownFingerprint`), the requester's fresh keys must still have exactly that one — else 'conflict' (the keys changed
 * while the dialog was open). A tick needed without a shown fingerprint: 'noFingerprint'.
 *
 * §15.5: every approval carries `spokeInPerson` (the one server-visible tick: «gesprochen» and «Code verglichen» for a
 * personal vault, «Code verglichen» otherwise) and the `shownFingerprint`. The trigger judges them where a tick is
 * needed and ignores them elsewhere, so the device's view of «new keys» need not match the trigger's.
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
  const isPersonal = vault.ownerKind === 'person';
  if (isPersonal && !spokeInPerson) throw new VaultRefusal('spokeInPerson');
  const [myShare, keys] = await Promise.all([
    strict(ctx.vaultService.myTrusteeShare(ctx.tenantId, ctx.me)),
    keysOf(ctx, [backup.dealerPersonKey, rec.requestedBy]),
  ]);
  ctx.check();
  const dealer = keys[backup.dealerPersonKey];
  if (!myShare || myShare.backupKeyId !== backup.backupKeyId || !dealer) throw new VaultRefusal('broken');
  const requester = keys[rec.requestedBy];
  if (!requester) throw new VaultRefusal('memberNoKeys');
  const needsTick = isPersonal || recoveryRequesterNewKeys(requester, rec.createdAt, ctx.now().slice(0, 8)); // today as StoreDate
  if (needsTick && !compared) throw new VaultRefusal('noFingerprint');
  // what was compared must be what gets the part: refuse keys that changed since the dialog showed them
  if (needsTick || shownFingerprint !== undefined) {
    const fp = await fingerprint(rec.requestedBy, requester.identityPublicKey, requester.signingPublicKey);
    ctx.check();
    if (fp !== shownFingerprint) throw new VaultRefusal(shownFingerprint === undefined ? 'noFingerprint' : 'conflict');
  }
  const approval = await releaseShareTo({
    myShare, me: ctx.keyset, myPersonKey: ctx.me, requester: publicKeysOf(requester),
    dealerSigningKey: dealer.signingPublicKey, tenantId: ctx.tenantId, requestKey,
    dealerKeysReplaced: keysReplacedSince(dealer, backup.createdAt),
    spokeInPerson: isPersonal ? spokeInPerson && compared : compared,
    ...(shownFingerprint !== undefined ? { shownFingerprint } : {}),
  });
  ctx.check();
  await ctx.vaultService.appendApproval(requestKey, approval);
}

/** The trustees whose approval of my request the server has checked (§15.5: `checkedAt`); unchecked ones never count. */
const checkedApprovers = (ctx: VaultBackupContext, rec: VaultRecoveryDoc, backup: VaultBackupKeyModel) =>
  checkedRecoveryApprovers(rec, backup.trusteePersonKeys ?? []).filter((k) => k !== ctx.me);

/**
 * Rebuilds the backup private key from my own trustee share and `threshold - 1` server-checked approvals of my
 * request. Each approval is opened with ITS trustee's signing key, my share with the dealer's; an approval that does
 * not verify is skipped. Parts that do not rebuild the stored public key refuse 'backupRenewed' (F12). Every raw part
 * is zeroed before this returns.
 */
async function rebuildBackupKey(ctx: VaultBackupContext, rec: VaultRecoveryDoc, backup: VaultBackupKeyModel, keys: Record<string, UserKeysModel>): Promise<CryptoKey> {
  const need = backup.threshold - 1;
  const approvers = checkedApprovers(ctx, rec, backup);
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
    // the public-key match is what makes unsigned parts (R28(b)) safe: a wrong reconstruction fails 'verify'.
    // F12: parts released for an earlier backup key do not rebuild the current one — that key was renewed meanwhile.
    try {
      return await combineBackupKey({ shares: parts, publicKey: backup.publicKey });
    } catch (e) {
      if (e instanceof VaultCryptoError && e.kind === 'verify') throw new VaultRefusal('backupRenewed');
      throw e;
    }
  } finally {
    for (const p of parts) p.fill(0);
  }
}

/** Everyone whose signing key a rebuild needs: the dealer and the approving trustees. */
const rebuildSigners = (rec: VaultRecoveryDoc, backup: VaultBackupKeyModel) => [backup.dealerPersonKey, ...(rec.approvals ?? []).map((a) => a.trusteePersonKey)];

/** A `_recovery` share ready for {@link replaceBackupKeyWith}, with its vault's name for a refusal that names it. */
export type NamedRecoveryShare = RecoveryShareInput & { vaultName: string };

/**
 * Every vault's `_recovery` share of the tenant, ready for {@link replaceBackupKeyWith}: each with its own epoch and
 * its granter's signing key (`grantedBy`, read from `userKeys`); `granterKeysReplaced` when the granter replaced their
 * keys after the vault existed (R28(a), `vault.createdAt` as the lower bound). Every read is strict, each granter read
 * on its own.
 *
 * A granter whose keys cannot be read — erased (no doc) or detached on tenant exit (read denied) — is handled like one
 * with replaced keys: the share is re-wrapped without the signature check. The R28 reasoning holds unchanged: only
 * members can write `_recovery`, the re-wrap stays AEAD-bound to tenant, vault, slot and epoch, and trust is decided
 * when the share is opened, not here; a share that does not open still blocks the renewal ('blockedVault'). A readable
 * granter whose signature fails is NOT relaxed: that blocks too.
 */
export async function collectRecoveryShares(ctx: VaultBackupContext): Promise<NamedRecoveryShare[]> {
  const vaults = await strict(ctx.vaultService.tenantVaultsStrict(ctx.tenantId));
  ctx.check();
  const shares = await Promise.all(vaults.map((v) => strict(ctx.vaultService.recoveryShareStrict(v.okey))));
  ctx.check();
  const found = vaults.flatMap((vault, i) => (shares[i] ? [{ vault, share: shares[i] }] : []));
  // one read per granter: a denied one must not fail the others (a batch read rejects as a whole)
  const granters = [...new Set(found.map((x) => x.share.grantedBy).filter((k) => !!k))];
  const read = await Promise.all(granters.map((k) => strict(readableKeysOf(ctx.userKeysService, k))));
  ctx.check();
  const keys: Record<string, UserKeysModel | undefined> = Object.fromEntries(granters.map((k, i) => [k, read[i]]));
  return found.map(({ vault, share }) => {
    if (!share.grantedBy) throw new VaultRefusal('blockedVault', vault.name || vault.okey); // nobody named: nothing to relax
    const granter = keys[share.grantedBy];
    return {
      vaultDocKey: vault.okey, vaultName: vault.name || vault.okey, share, expectedEpoch: share.keyEpoch,
      granterSigningKey: granter?.signingPublicKey, granterKeysReplaced: !granter || keysReplacedSince(granter, vault.createdAt),
    };
  });
}

/**
 * {@link replaceBackupKeyWith} for a recovery or a trustee change: a `_recovery` share that is not trusted or does not
 * open refuses 'blockedVault' naming its vault — the renewal stays atomic (§15.3), so that vault blocks it.
 */
export async function renewBackupKey(a: Omit<Parameters<typeof replaceBackupKeyWith>[0], 'recoveryShares'> & { recoveryShares: NamedRecoveryShare[] }) {
  try {
    return await replaceBackupKeyWith(a);
  } catch (e) {
    if (!(e instanceof VaultRecoveryShareError)) throw e;
    const vault = a.recoveryShares.find((x) => x.vaultDocKey === e.vaultDocKey);
    throw new VaultRefusal('blockedVault', vault?.vaultName ?? e.vaultDocKey);
  }
}

/** F12, second net: the server saw another backup key than the request was approved for, or the proof by it fails. */
const COMPLETE_REFUSALS: Record<string, VaultError> = {
  'backup key changed meanwhile': 'backupRenewed',
  'proof does not verify': 'backupRenewed',
  'not enough approvals': 'notEnoughApprovals',
  'recovery not open': 'recoveryClosed',
  'recovery expired': 'recoveryClosed',
};

/**
 * §7.2 step 4 with §15.3: with enough server-checked approvals my device rebuilds the backup private key in memory,
 * opens the vault's recovery share (checked against ITS granter's signing key, `grantedBy`) and seals a share for the
 * target signed by me (carrying the `_recovery` share's `previousKeys`). With the same rebuilt key it then renews the
 * backup key — a new key dealt to the SAME trustees and threshold, signed by me as its dealer, every vault's `_recovery`
 * share re-wrapped to it, the proof signed by the old key — and hands both to `replaceBackupKey`, which writes the
 * target's share, the new key and closes the request in one transaction. When that fails the request stays open.
 *
 * First, before anything is rebuilt or opened, the backup key's dealer signature must be 'verified', else
 * 'backupUnverified': its trustee list and threshold are what the renewal deals to and signs with me as the dealer, so
 * they must be anchored (an 'invalid' or 'unsigned' doc could name a forger as a trustee or lower the threshold).
 *
 * F12: approvals released for an earlier backup key do not rebuild the current public key — 'backupRenewed', before
 * any vault share is opened and before the op (a re-sign only bumps `updatedAt`, keeps the key and completes). The op
 * refusals `proof does not verify` / `backup key changed meanwhile` map to the same kind (second net).
 *
 * A vault whose `_recovery` share blocks the renewal, or a trustee without keys, refuses naming them ('blockedVault',
 * 'blockedTrustee'). The backup key and the vault key are local to this call and forgotten when it returns.
 */
export async function completeRecoveryRequest(ctx: VaultBackupContext, requestKey: string): Promise<void> {
  const rec = await openRequest(ctx, requestKey);
  if (rec.requestedBy !== ctx.me) throw new VaultRefusal('failed');
  const backup = await myBackupKey(ctx);
  // trustees and threshold below come only from this doc, so it must carry a valid dealer signature
  const { trust } = await strict(checkBackupKey(ctx.userKeysService, backup));
  ctx.check();
  if (trust !== 'verified') throw new VaultRefusal('backupUnverified');
  if (checkedApprovers(ctx, rec, backup).length < backup.threshold - 1) throw new VaultRefusal('notEnoughApprovals');
  const [vault, recShare] = await Promise.all([strict(ctx.vaultService.readVault(rec.vaultKey)), strict(ctx.vaultService.recoveryShareStrict(rec.vaultKey))]);
  ctx.check();
  if (!vault) throw new VaultRefusal('failed');
  const refusal = recoveryTargetRefusal(vault, rec.targetPersonKey);
  if (refusal) throw new VaultRefusal(refusal);
  if (!recShare || recShare.backupKeyId !== backup.backupKeyId) throw new VaultRefusal('noRecoveryShare');
  if (recShare.keyEpoch !== vault.keyEpoch) throw new VaultRefusal('conflict');
  const trustees = backup.trusteePersonKeys ?? [];
  // every `_recovery` share of the tenant, read before the key is rebuilt (granterKeysReplaced from userKeys only)
  const recoveryShares = await collectRecoveryShares(ctx);
  // the granter on its own: keys detached on their exit (read denied) block this vault's recovery, they are not 'offline'
  const [keys, granter] = await Promise.all([
    keysOf(ctx, [...rebuildSigners(rec, backup), ...trustees, rec.targetPersonKey]),
    recShare.grantedBy ? strict(readableKeysOf(ctx.userKeysService, recShare.grantedBy)) : undefined,
  ]);
  ctx.check();
  const target = keys[rec.targetPersonKey];
  if (!target) throw new VaultRefusal('memberNoKeys');
  if (!granter) throw new VaultRefusal('blockedVault', vault.name || vault.okey);
  const keyless = trustees.find((k) => !keys[k]);
  if (keyless) throw new VaultRefusal('blockedTrustee', keyless);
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
    ctx.check();
    const share = await grantShare({
      vaultKey, granter: ctx.keyset, granterPersonKey: ctx.me, tenantId: ctx.tenantId, vaultDocKey: vault.okey,
      keyEpoch: vault.keyEpoch, recipient: publicKeysOf(target), recipientPersonKey: rec.targetPersonKey,
      previousKeys: recShare.previousKeys,
    });
    ctx.check();
    // §15.3: the same trustees and threshold, me as the dealer (as the trustee-change ceremony)
    const replacement = await renewBackupKey({
      oldPrivate: backupPrivate, oldPublicKey: backup.publicKey, oldBackupKeyId: backup.backupKeyId, recoveryShares,
      newTrustees: trustees.map((k) => ({ personKey: k, publicKeys: publicKeysOf(keys[k]) })),
      threshold: backup.threshold, dealer: ctx.keyset, dealerPersonKey: ctx.me, tenantId: ctx.tenantId,
    });
    backupPrivate = undefined; // not needed any more
    ctx.check();
    const n = replacement.newBackupKey;
    try {
      await ctx.vaultService.replaceBackupKey({
        newBackupKey: { backupKeyId: n.backupKeyId, publicKey: n.publicKey, threshold: n.threshold, trusteePersonKeys: n.trusteePersonKeys },
        trusteeShares: replacement.trusteeShares, recoveryShares: replacement.recoveryShares, proof: replacement.proof,
        dealerSignature: replacement.dealerSignature, recovery: { recoveryKey: requestKey, share },
      });
    } catch (e) {
      mapOpRefusal(e, COMPLETE_REFUSALS);
    }
  } finally {
    vaultKey?.fill(0);
    backupPrivate = undefined;
  }
}
