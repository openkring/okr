import { enforce, omitWhen, staticSuite, test } from 'vest';

import { PFX } from './vault-i18n';
import { trusteeSelectionRefusal, VAULT_MIN_THRESHOLD } from './recovery/recovery';

/** «Tresor-Treuhänder» (§7.1, §7.3): the trustees an admin picks and how many of them it takes. */
export interface VaultTrusteesFormModel {
  trusteePersonKeys: string[];
  /** how many trustees together can recover a vault, 2 … number of trustees */
  threshold: number;
}

export function newVaultTrusteesFormModel(trusteePersonKeys: string[] = [], threshold = VAULT_MIN_THRESHOLD): VaultTrusteesFormModel {
  return { trusteePersonKeys: [...trusteePersonKeys], threshold };
}

export const vaultTrusteesValidations = staticSuite((model: VaultTrusteesFormModel) => {
  const keys = model.trusteePersonKeys ?? [];
  test('trusteePersonKeys', PFX + 'validation.trusteeCount', () => {
    // the threshold is checked on its own field: here any valid threshold (the minimum) stands in
    enforce(trusteeSelectionRefusal(keys, VAULT_MIN_THRESHOLD)).isUndefined();
  });
  test('threshold', PFX + 'validation.threshold', () => {
    enforce(Number.isInteger(model.threshold) && model.threshold >= VAULT_MIN_THRESHOLD && model.threshold <= Math.max(keys.length, VAULT_MIN_THRESHOLD)).equals(true);
  });
});

/** «Tresor wiederherstellen» (§7.2 step 1): which vault, and who gets access again. */
export interface VaultRecoveryRequestFormModel {
  vaultKey: string;
  targetPersonKey: string;
}

export function newVaultRecoveryRequestFormModel(vaultKey = '', targetPersonKey = ''): VaultRecoveryRequestFormModel {
  return { vaultKey, targetPersonKey };
}

export const vaultRecoveryRequestValidations = staticSuite((model: VaultRecoveryRequestFormModel) => {
  test('vaultKey', PFX + 'validation.recoveryVault', () => {
    enforce(model.vaultKey ?? '').isNotEmpty();
  });
  test('targetPersonKey', PFX + 'validation.recoveryTarget', () => {
    enforce(model.targetPersonKey ?? '').isNotEmpty();
  });
});

/**
 * A trustee approves a recovery (§7.2 step 3): what the dialog shows, «Ich habe mit der Person gesprochen» and —
 * for a personal vault and when the requester's keys are new (I6, F13) — their fingerprint with «Ich habe den Code
 * verglichen».
 */
export interface VaultRecoveryApproveFormModel {
  vaultName: string;
  targetName: string;
  requesterName: string;
  /** a personal vault: the approval needs «Ich habe mit der Person gesprochen» */
  isPersonal: boolean;
  spokeInPerson: boolean;
  /** the requester's keys are new (recoveryRequesterNewKeys): the fingerprint must be compared (as for a personal vault) */
  requesterNewKeys: boolean;
  /** the fingerprint of the requester's keys the approval is bound to ('' when they have none) */
  requesterFingerprint: string;
  /** «Ich habe den Code verglichen» */
  compared: boolean;
}

export function newVaultRecoveryApproveFormModel(
  vaultName: string, targetName: string, requesterName: string, isPersonal: boolean, requesterNewKeys = false, requesterFingerprint = '',
): VaultRecoveryApproveFormModel {
  return { vaultName, targetName, requesterName, isPersonal, spokeInPerson: false, requesterNewKeys, requesterFingerprint, compared: false };
}

export const vaultRecoveryApproveValidations = staticSuite((model: VaultRecoveryApproveFormModel) => {
  omitWhen(!model.isPersonal, () => {
    test('spokeInPerson', PFX + 'validation.spokeInPerson', () => {
      enforce(model.spokeInPerson).equals(true);
    });
  });
  // F13: the server checks one tick (spokeInPerson) against the shown fingerprint for both cases (§15.5)
  omitWhen(!model.isPersonal && !model.requesterNewKeys, () => {
    test('compared', PFX + 'validation.confirmCompare', () => {
      enforce(model.compared).equals(true);
    });
    test('requesterFingerprint', PFX + 'validation.confirmFingerprint', () => {
      enforce(model.requesterFingerprint ?? '').isNotEmpty();
    });
  });
});

/**
 * A current trustee approves a trustee change (§15.2): the change it is for, «Ich habe die neue Liste geprüft» and —
 * when the proposer's keys are new (§6.2, same gate as a recovery approval, I6) — their fingerprint with «Ich habe den
 * Code verglichen».
 */
export interface VaultTrusteeChangeApproveFormModel {
  changeKey: string;
  confirmed: boolean;
  /** the proposer's keys are new (recoveryRequesterNewKeys): the fingerprint must be compared */
  proposerNewKeys: boolean;
  /** the fingerprint of the proposer's keys the approval is bound to ('' when they have none) */
  proposerFingerprint: string;
  compared: boolean;
}

export function newVaultTrusteeChangeApproveFormModel(changeKey = '', proposerNewKeys = false, proposerFingerprint = ''): VaultTrusteeChangeApproveFormModel {
  return { changeKey, confirmed: false, proposerNewKeys, proposerFingerprint, compared: false };
}

/** What the approve dialog shows read only (§15.2): who proposes, the old and the new list with their thresholds. */
export interface VaultTrusteeChangeApproveView {
  proposerName: string;
  oldNames: string[];
  oldThreshold: number;
  newNames: string[];
  newThreshold: number;
}

export const vaultTrusteeChangeApproveValidations = staticSuite((model: VaultTrusteeChangeApproveFormModel) => {
  test('confirmed', PFX + 'validation.changeConfirm', () => {
    enforce(model.confirmed).equals(true);
  });
  omitWhen(!model.proposerNewKeys, () => {
    test('compared', PFX + 'validation.confirmCompare', () => {
      enforce(model.compared).equals(true);
    });
    test('proposerFingerprint', PFX + 'validation.confirmFingerprint', () => {
      enforce(model.proposerFingerprint ?? '').isNotEmpty();
    });
  });
});
