import type { RecoveryApproval, UserKeysModel, VaultBackupKeyModel, VaultModel, VaultOwnerKind, VaultRecoveryModel, VaultTrusteeChangeModel } from '@okr/shared-models';
import { VAULT_RECOVERY_SHARE_ID } from '@okr/shared-models';
import { recoveryRequesterNewKeys } from '../membership/membership';

/** At most 10 trustees (R19: the rules bound for approvals); the threshold is 2 … n (§7.1). */
export const VAULT_MAX_TRUSTEES = 10;
export const VAULT_MIN_THRESHOLD = 2;
/** A recovery request expires after 7 days (§7.2). */
export const VAULT_RECOVERY_DAYS = 7;

/** Why a trustee list or threshold is refused: 'trustees' (2 … 10 distinct persons, threshold 2 … n). */
export function trusteeSelectionRefusal(trustees: string[], threshold: number): 'trustees' | undefined {
  const n = trustees.length;
  if (n < VAULT_MIN_THRESHOLD || n > VAULT_MAX_TRUSTEES || new Set(trustees).size !== n || trustees.some((k) => !k)) return 'trustees';
  if (!Number.isInteger(threshold) || threshold < VAULT_MIN_THRESHOLD || threshold > n) return 'trustees';
  return undefined;
}

/**
 * Who may receive a recovered share (§7.2 step 1): for a personal vault only its owner (on their new
 * account keys), for an office vault a current member. Never `_recovery`, never someone who is no member.
 */
export function recoveryTargetRefusal(vault: Pick<VaultModel, 'ownerKind' | 'ownerKey' | 'memberPersonKeys'>, target: string): 'recoveryTarget' | undefined {
  if (!target || target === VAULT_RECOVERY_SHARE_ID || !(vault.memberPersonKeys ?? []).includes(target)) return 'recoveryTarget';
  if (vault.ownerKind === 'person' && target !== vault.ownerKey) return 'recoveryTarget';
  return undefined;
}

/** Distinct approving trustees who are current trustees and not the requester (as the `recoveryShare` op counts them). */
export function recoveryApprovers(r: Pick<VaultRecoveryModel, 'approvals' | 'requestedBy'>, trustees: string[]): string[] {
  return approversOf(r.approvals, r.requestedBy, trustees);
}

/** Like {@link recoveryApprovers}, but only approvals the function stamped with `checkedAt` (§15 ticks). */
export function checkedRecoveryApprovers(r: Pick<VaultRecoveryModel, 'approvals' | 'requestedBy'>, trustees: string[]): string[] {
  return approversOf(r.approvals, r.requestedBy, trustees, true);
}

/** Distinct approving current trustees other than `excluded`; with `checkedOnly` only those whose approval has `checkedAt`. */
export function approversOf(approvals: RecoveryApproval[] | undefined, excluded: string, trustees: string[], checkedOnly = false): string[] {
  const out: string[] = [];
  for (const a of approvals ?? []) {
    const k = a?.trusteePersonKey;
    if (k && k !== excluded && trustees.includes(k) && !out.includes(k) && (!checkedOnly || !!a.checkedAt)) out.push(k);
  }
  return out;
}

/** A trustee approval needs the in-person / fingerprint tick for a personal vault or a requester with new keys. */
export function approvalNeedsTick(a: { ownerKind: VaultOwnerKind; requesterKeys: UserKeysModel | undefined; requestCreatedAt: string; today: string }): boolean {
  return a.ownerKind === 'person' || recoveryRequesterNewKeys(a.requesterKeys, a.requestCreatedAt, a.today);
}

/** Why a ticked approval is refused: the trustee did not confirm speaking to the requester, or the fingerprint they saw differs. */
export function approvalTickRefusal(a: { approval: RecoveryApproval; needsTick: boolean; requesterFingerprint: string }): 'spokeInPerson' | 'fingerprint' | undefined {
  if (!a.needsTick) return undefined;
  if (a.approval.spokeInPerson !== true) return 'spokeInPerson';
  if (!a.approval.shownFingerprint || a.approval.shownFingerprint !== a.requesterFingerprint) return 'fingerprint';
  return undefined;
}

/** A trustee change expires after 7 days (§15). */
export const VAULT_TRUSTEE_CHANGE_DAYS = 7;

export function trusteeChangeIsOpen(c: Pick<VaultTrusteeChangeModel, 'state' | 'expiresAt'>, now: string): boolean {
  return c.state === 'open' && (!c.expiresAt || now <= c.expiresAt);
}

/** Why a trustee-change proposal is refused (§15). */
export function trusteeChangeProposalRefusal(a: {
  isAdmin: boolean;
  me: string;
  current: Pick<VaultBackupKeyModel, 'trusteePersonKeys' | 'threshold'> | undefined;
  trustees: string[];
  threshold: number;
  openChange: boolean;
}): 'notAdmin' | 'notTrustee' | 'trustees' | 'unchanged' | 'changeOpen' | undefined {
  if (!a.isAdmin) return 'notAdmin';
  const cur = a.current?.trusteePersonKeys ?? [];
  if (!a.me || !cur.includes(a.me)) return 'notTrustee';
  if (trusteeSelectionRefusal(a.trustees, a.threshold)) return 'trustees';
  if (a.threshold === a.current?.threshold && a.trustees.length === cur.length && a.trustees.every((k) => cur.includes(k))) return 'unchanged';
  if (a.openChange) return 'changeOpen';
  return undefined;
}

/** A request is open while its state is 'open' and `now` (StoreDateTime) has not passed `expiresAt`. */
export function recoveryIsOpen(r: Pick<VaultRecoveryModel, 'state' | 'expiresAt'>, now: string): boolean {
  return r.state === 'open' && (!r.expiresAt || now <= r.expiresAt);
}

/**
 * R28: true when the person replaced their account keys AFTER `since` (both StoreDateTime). Only then may a
 * signature that fails under their current key fall back to key confirmation; a missing date on either side
 * is never «later», so the signature failure stays a refusal.
 */
export function keysReplacedSince(k: { keysReplacedAt?: string } | undefined, since: string | undefined): boolean {
  const at = k?.keysReplacedAt ?? '';
  return !!at && !!since && at > since;
}
