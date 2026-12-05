import { describe, expect, it } from 'vitest';

import {
  newVaultRecoveryApproveFormModel, newVaultRecoveryRequestFormModel, newVaultTrusteeChangeApproveFormModel, newVaultTrusteesFormModel, vaultRecoveryApproveValidations,
  vaultRecoveryRequestValidations, vaultTrusteeChangeApproveValidations, vaultTrusteesValidations,
} from './vault-recovery.validations';

describe('vaultTrusteesValidations', () => {
  it('2 … 10 distinct trustees and a threshold of 2 … n', () => {
    expect(vaultTrusteesValidations(newVaultTrusteesFormModel(['a', 'b'], 2)).isValid()).toBe(true);
    expect(vaultTrusteesValidations(newVaultTrusteesFormModel(['a'], 2)).hasErrors('trusteePersonKeys')).toBe(true);
    expect(vaultTrusteesValidations(newVaultTrusteesFormModel(['a', 'b'], 3)).hasErrors('threshold')).toBe(true);
    expect(vaultTrusteesValidations(newVaultTrusteesFormModel(['a', 'b', 'c'], 1)).hasErrors('threshold')).toBe(true);
    const eleven = Array.from({ length: 11 }, (_, i) => 'p' + i);
    expect(vaultTrusteesValidations(newVaultTrusteesFormModel(eleven, 2)).hasErrors('trusteePersonKeys')).toBe(true);
  });
});

describe('vaultRecoveryRequestValidations', () => {
  it('needs a vault and a target', () => {
    expect(vaultRecoveryRequestValidations(newVaultRecoveryRequestFormModel()).hasErrors('vaultKey')).toBe(true);
    expect(vaultRecoveryRequestValidations(newVaultRecoveryRequestFormModel('v1')).hasErrors('targetPersonKey')).toBe(true);
    expect(vaultRecoveryRequestValidations(newVaultRecoveryRequestFormModel('v1', 'p1')).isValid()).toBe(true);
  });
});

describe('vaultRecoveryApproveValidations', () => {
  it('personal vault: needs «Ich habe mit der Person gesprochen»; office vault: valid as it is', () => {
    const personal = newVaultRecoveryApproveFormModel('Privat', 'Anna', 'Beat', true);
    expect(vaultRecoveryApproveValidations(personal).hasErrors('spokeInPerson')).toBe(true);
    expect(vaultRecoveryApproveValidations({ ...personal, spokeInPerson: true }).isValid()).toBe(true);
    expect(vaultRecoveryApproveValidations(newVaultRecoveryApproveFormModel('Kasse', 'Anna', 'Beat', false)).isValid()).toBe(true);
  });
});

describe('vaultTrusteeChangeApproveValidations', () => {
  it('the approve form is invalid until confirmed', () => {
    const m = newVaultTrusteeChangeApproveFormModel('c1');
    expect(m).toEqual({ changeKey: 'c1', confirmed: false });
    expect(vaultTrusteeChangeApproveValidations(m).hasErrors('confirmed')).toBe(true);
    expect(vaultTrusteeChangeApproveValidations({ ...m, confirmed: true }).isValid()).toBe(true);
  });
});
