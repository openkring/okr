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

/** A trustee approves a recovery (§7.2 step 3): what the dialog shows and «Ich habe mit der Person gesprochen». */
export interface VaultRecoveryApproveFormModel {
  vaultName: string;
  targetName: string;
  requesterName: string;
  /** a personal vault: the approval needs «Ich habe mit der Person gesprochen» */
  isPersonal: boolean;
  spokeInPerson: boolean;
}

export function newVaultRecoveryApproveFormModel(vaultName: string, targetName: string, requesterName: string, isPersonal: boolean): VaultRecoveryApproveFormModel {
  return { vaultName, targetName, requesterName, isPersonal, spokeInPerson: false };
}

export const vaultRecoveryApproveValidations = staticSuite((model: VaultRecoveryApproveFormModel) => {
  omitWhen(!model.isPersonal, () => {
    test('spokeInPerson', PFX + 'validation.spokeInPerson', () => {
      enforce(model.spokeInPerson).equals(true);
    });
  });
});
