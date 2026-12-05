import { firstValueFrom } from 'rxjs';

import { DateFormat, getTodayStr } from '@okr/shared-util-core';
import type { VaultTrusteeChangeDoc } from '@okr/security-vault-data-access';
import {
  approversOf, combineBackupKey, fingerprint, keysReplacedSince, openRecoveryApproval, openTrusteeShare, releaseShareTo, replaceBackupKeyWith, trusteeChangeIsOpen,
  recoveryRequesterNewKeys, trusteeChangeProposalRefusal,
} from '@okr/security-vault-util';

import { keysOf, myBackupKey, publicKeysOf, strict, type VaultBackupContext } from './vault-backup';
import { VaultRefusal } from './vault-error';
import type { VaultError } from './vault.store';

/**
 * The trustee-change ceremony (spec 1.196 §15.2), as plain async functions the VaultStore runs with its unlocked
 * keyset (like vault-backup.ts; they never touch store state).
 *
 * An admin who is a current trustee proposes a new list (the `proposeTrusteeChange` op writes the change doc); every
 * other current trustee approves on their own device by re-wrapping their Shamir part to the proposer, bound to the
 * change (`purpose: 'trusteeChange'` — such a part never opens as a recovery approval). With `t` parts (their own share
 * counts) the proposer's device rebuilds the OLD backup key, deals the new one to the new list, re-wraps every vault's
 * `_recovery` share and signs the proof — all handed to `replaceBackupKey` with the `changeKey`.
 *
 * The ceremony is also the repair path for a backup key whose dealer signature is 'invalid' (§15.1): nothing here
 * refuses on the stored trust. Completion is anchored by combineBackupKey's match with the stored public key and by the
 * server's check of the proof by the old key; the new document is signed by the proposer as its dealer.
 */

/** The change, open and not expired — else 'recoveryClosed' («abgeschlossen oder abgelaufen»). */
async function openChange(ctx: VaultBackupContext, changeKey: string): Promise<VaultTrusteeChangeDoc> {
  const change = await strict(ctx.vaultService.readTrusteeChange(changeKey));
  ctx.check();
  if (!change || !trusteeChangeIsOpen(change, ctx.now())) throw new VaultRefusal('recoveryClosed');
  return change;
}

/** Maps a refusal message of the `vault` callable to its error kind; anything else is rethrown as it is. */
function mapOpRefusal(e: unknown, map: Record<string, VaultError>): never {
  const message = (e as { message?: unknown } | null)?.message;
  const kind = typeof message === 'string' ? map[message] : undefined;
  if (kind) throw new VaultRefusal(kind);
  throw e;
}

const PROPOSE_REFUSALS: Record<string, VaultError> = {
  'not an admin': 'notAdmin',
  'not a trustee': 'notTrustee',
  'nothing changes': 'unchanged',
  'a change is already open': 'changeOpen',
  'a new trustee has no vault keys': 'trusteeNoKeys',
};

/** F12, second net: the server saw another backup key than the change was proposed for, or the proof by the old key fails. */
const COMPLETE_REFUSALS: Record<string, VaultError> = {
  'backup key changed meanwhile': 'backupRenewed',
  'proof does not verify': 'backupRenewed',
  'not enough approvals': 'notEnoughApprovals',
  'change not open': 'recoveryClosed',
  'change expired': 'recoveryClosed',
};

/**
 * «Treuhänder-Wechsel beantragen» (§15.2): the device checks first — admin, current trustee, 2 … 10 trustees and a
 * threshold of 2 … n, not the current list, no change already open, every new trustee has account keys — then the
 * `proposeTrusteeChange` op writes the change (the server checks the same again). @returns the change's key
 */
export async function proposeTrusteeChange(ctx: VaultBackupContext, trustees: string[], threshold: number): Promise<string> {
  const [backup, changes] = await Promise.all([
    strict(ctx.vaultService.readBackupKey(ctx.tenantId)),
    strict(firstValueFrom(ctx.vaultService.trusteeChanges(ctx.tenantId))),
  ]);
  ctx.check();
  if (!backup) throw new VaultRefusal('noBackupKey');
  const now = ctx.now();
  const refusal = trusteeChangeProposalRefusal({
    isAdmin: ctx.isAdmin, me: ctx.me, current: backup, trustees, threshold, openChange: changes.some((c) => trusteeChangeIsOpen(c, now)),
  });
  if (refusal) throw new VaultRefusal(refusal);
  const keys = await keysOf(ctx, trustees);
  ctx.check();
  if (trustees.some((k) => !keys[k])) throw new VaultRefusal('trusteeNoKeys');
  try {
    return (await ctx.vaultService.proposeTrusteeChange([...trustees], threshold)).changeKey;
  } catch (e) {
    mapOpRefusal(e, PROPOSE_REFUSALS);
  }
}

/**
 * A current trustee approves a change (§15.2): never their own proposal, once, while it is open and still for the
 * current backup key. Their trustee share (checked against the dealer's signing key) is re-wrapped to the proposer,
 * signed and bound to the change (`purpose: 'trusteeChange'`). Same I6 gate as approveRecoveryRequest: when the
 * proposer's keys are new (`compared` must be set) or the dialog showed a fingerprint (`shownFingerprint`), the keys
 * the part is wrapped to must have exactly that fingerprint — else 'noFingerprint' / 'conflict', nothing released.
 */
export async function approveTrusteeChange(ctx: VaultBackupContext, changeKey: string, compared = false, shownFingerprint?: string): Promise<void> {
  const change = await openChange(ctx, changeKey);
  if (change.proposedBy === ctx.me) throw new VaultRefusal('ownRequest');
  if ((change.approvals ?? []).some((a) => a.trusteePersonKey === ctx.me)) throw new VaultRefusal('alreadyApproved');
  const backup = await myBackupKey(ctx);
  if (change.oldBackupKeyId !== backup.backupKeyId) throw new VaultRefusal('backupRenewed');
  const [myShare, keys] = await Promise.all([
    strict(ctx.vaultService.myTrusteeShare(ctx.tenantId, ctx.me)),
    keysOf(ctx, [backup.dealerPersonKey, change.proposedBy]),
  ]);
  ctx.check();
  const dealer = keys[backup.dealerPersonKey];
  if (!myShare || myShare.backupKeyId !== backup.backupKeyId || !dealer) throw new VaultRefusal('broken');
  const proposer = keys[change.proposedBy];
  if (!proposer) throw new VaultRefusal('memberNoKeys');
  // the I6 gate of approveRecoveryRequest: a proposer whose keys are new gets a part only after the code was compared
  const newKeys = recoveryRequesterNewKeys(proposer, change.createdAt, getTodayStr(DateFormat.StoreDate));
  if (newKeys && !compared) throw new VaultRefusal('noFingerprint');
  // what was compared must be what gets the part: refuse keys that changed since the dialog showed them
  if (newKeys || shownFingerprint !== undefined) {
    const fp = await fingerprint(change.proposedBy, proposer.identityPublicKey, proposer.signingPublicKey);
    ctx.check();
    if (fp !== shownFingerprint) throw new VaultRefusal(shownFingerprint === undefined ? 'noFingerprint' : 'conflict');
  }
  const approval = await releaseShareTo({
    myShare, me: ctx.keyset, myPersonKey: ctx.me, requester: publicKeysOf(proposer), dealerSigningKey: dealer.signingPublicKey,
    tenantId: ctx.tenantId, requestKey: changeKey, dealerKeysReplaced: keysReplacedSince(dealer, backup.createdAt), purpose: 'trusteeChange',
  });
  ctx.check();
  await ctx.vaultService.appendChangeApproval(changeKey, approval);
}

/**
 * Every vault's `_recovery` share of the tenant, ready for {@link replaceBackupKeyWith}: each with its own epoch and
 * its granter's signing key (`grantedBy`, read from `userKeys`); `granterKeysReplaced` when the granter replaced their
 * keys after the vault existed (R28(a), `vault.createdAt` as the lower bound). Every read is strict.
 */
export async function collectRecoveryShares(ctx: VaultBackupContext): Promise<Parameters<typeof replaceBackupKeyWith>[0]['recoveryShares']> {
  const vaults = await strict(ctx.vaultService.tenantVaultsStrict(ctx.tenantId));
  ctx.check();
  const shares = await Promise.all(vaults.map((v) => strict(ctx.vaultService.recoveryShareStrict(v.okey))));
  ctx.check();
  const found = vaults.flatMap((vault, i) => (shares[i] ? [{ vault, share: shares[i] }] : []));
  const keys = await keysOf(ctx, found.map((x) => x.share.grantedBy));
  ctx.check();
  return found.map(({ vault, share }) => {
    const granter = keys[share.grantedBy];
    if (!granter) throw new VaultRefusal('broken');
    return {
      vaultDocKey: vault.okey, share, expectedEpoch: share.keyEpoch, granterSigningKey: granter.signingPublicKey,
      granterKeysReplaced: keysReplacedSince(granter, vault.createdAt),
    };
  });
}

/**
 * The proposer completes a change (§15.2). F12: first — before any part is opened — the change must still be for the
 * stored backup key and older than its last update, else 'backupRenewed'. Then own part + `threshold - 1` approval
 * parts rebuild the old key (combineBackupKey checks it against the stored public key), every `_recovery` share is
 * re-wrapped to a new key dealt to the new list, signed by me as the dealer, and `replaceBackupKey` finishes the change.
 * The raw parts are zeroed and the old private key dropped before this returns.
 */
export async function completeTrusteeChange(ctx: VaultBackupContext, changeKey: string): Promise<void> {
  const change = await openChange(ctx, changeKey);
  if (change.proposedBy !== ctx.me) throw new VaultRefusal('failed');
  const backup = await myBackupKey(ctx);
  if (backup.backupKeyId !== change.oldBackupKeyId || (backup.updatedAt ?? '') > (change.createdAt ?? '')) throw new VaultRefusal('backupRenewed');
  const need = backup.threshold - 1;
  const approvers = approversOf(change.approvals, ctx.me, backup.trusteePersonKeys ?? []);
  if (approvers.length < need) throw new VaultRefusal('notEnoughApprovals');
  const newTrustees = change.newTrusteePersonKeys ?? [];
  const recoveryShares = await collectRecoveryShares(ctx);
  const [myShare, keys] = await Promise.all([
    strict(ctx.vaultService.myTrusteeShare(ctx.tenantId, ctx.me)),
    keysOf(ctx, [backup.dealerPersonKey, ...approvers, ...newTrustees]),
  ]);
  ctx.check();
  if (newTrustees.some((k) => !keys[k])) throw new VaultRefusal('trusteeNoKeys');
  const dealer = keys[backup.dealerPersonKey];
  if (!myShare || myShare.backupKeyId !== backup.backupKeyId || !dealer) throw new VaultRefusal('broken');

  const parts: Uint8Array[] = [];
  let oldPrivate: CryptoKey | undefined;
  try {
    parts.push(await openTrusteeShare({
      myShare, me: ctx.keyset, myPersonKey: ctx.me, dealerSigningKey: dealer.signingPublicKey, tenantId: ctx.tenantId,
      dealerKeysReplaced: keysReplacedSince(dealer, backup.createdAt),
    }));
    for (const k of approvers) {
      if (parts.length > need) break;
      const approval = change.approvals.find((a) => a.trusteePersonKey === k);
      const trustee = keys[k];
      if (!approval || !trustee) continue;
      try {
        parts.push(await openRecoveryApproval({
          approval, me: ctx.keyset, requestKey: changeKey, tenantId: ctx.tenantId, trusteeSigningKey: trustee.signingPublicKey, purpose: 'trusteeChange',
        }));
      } catch {
        // a forged or garbled approval: the next one may still do
      }
    }
    if (parts.length <= need) throw new VaultRefusal('notEnoughApprovals');
    ctx.check();
    // the public-key match anchors the rebuild — also for a backup key whose dealer signature is invalid
    oldPrivate = await combineBackupKey({ shares: parts, publicKey: backup.publicKey });
    const replacement = await replaceBackupKeyWith({
      oldPrivate, oldPublicKey: backup.publicKey, oldBackupKeyId: backup.backupKeyId, recoveryShares,
      newTrustees: newTrustees.map((k) => ({ personKey: k, publicKeys: publicKeysOf(keys[k]) })),
      threshold: change.newThreshold, dealer: ctx.keyset, dealerPersonKey: ctx.me, tenantId: ctx.tenantId,
    });
    oldPrivate = undefined;
    ctx.check();
    const n = replacement.newBackupKey;
    try {
      await ctx.vaultService.replaceBackupKey({
        newBackupKey: { backupKeyId: n.backupKeyId, publicKey: n.publicKey, threshold: n.threshold, trusteePersonKeys: n.trusteePersonKeys },
        trusteeShares: replacement.trusteeShares, recoveryShares: replacement.recoveryShares, proof: replacement.proof,
        dealerSignature: replacement.dealerSignature, changeKey,
      });
    } catch (e) {
      mapOpRefusal(e, COMPLETE_REFUSALS);
    }
  } finally {
    oldPrivate = undefined;
    for (const p of parts) p.fill(0);
  }
}

/** The proposer withdraws an open change. */
export async function cancelTrusteeChange(ctx: VaultBackupContext, changeKey: string): Promise<void> {
  const change = await openChange(ctx, changeKey);
  if (change.proposedBy !== ctx.me) throw new VaultRefusal('failed');
  await ctx.vaultService.cancelTrusteeChange(changeKey);
}
