import type { VaultModel, VaultRecoveryModel } from '@okr/shared-models';
import { VAULT_RECOVERY_SHARE_ID } from '@okr/shared-models';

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
  const out: string[] = [];
  for (const a of r.approvals ?? []) {
    const k = a?.trusteePersonKey;
    if (k && k !== r.requestedBy && trustees.includes(k) && !out.includes(k)) out.push(k);
  }
  return out;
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
