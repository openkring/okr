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
  it('personal vault: invalid until spokeInPerson, compared and a fingerprint', () => {
    const personal = newVaultRecoveryApproveFormModel('Privat', 'Anna', 'Beat', true);
    const v = (m: Partial<typeof personal>) => vaultRecoveryApproveValidations({ ...personal, ...m });
    expect(v({}).hasErrors('spokeInPerson')).toBe(true);
    expect(v({}).hasErrors('compared')).toBe(true);
    expect(v({}).hasErrors('requesterFingerprint')).toBe(true);
    expect(v({ spokeInPerson: true }).isValid()).toBe(false);
    expect(v({ spokeInPerson: true, compared: true }).hasErrors('requesterFingerprint')).toBe(true);
    expect(v({ compared: true, requesterFingerprint: '12345' }).hasErrors('spokeInPerson')).toBe(true);
    expect(v({ spokeInPerson: true, compared: true, requesterFingerprint: '12345' }).isValid()).toBe(true);
  });

  it('office vault, new keys: invalid until compared', () => {
    const office = newVaultRecoveryApproveFormModel('Kasse', 'Anna', 'Beat', false, true, '12345');
    expect(vaultRecoveryApproveValidations(office).hasErrors('compared')).toBe(true);
    expect(vaultRecoveryApproveValidations(office).hasErrors('spokeInPerson')).toBe(false);
    expect(vaultRecoveryApproveValidations({ ...office, compared: true }).isValid()).toBe(true);
  });

  it('office vault, old keys: valid without ticks', () => {
    expect(vaultRecoveryApproveValidations(newVaultRecoveryApproveFormModel('Kasse', 'Anna', 'Beat', false, false, '12345')).isValid()).toBe(true);
    expect(vaultRecoveryApproveValidations(newVaultRecoveryApproveFormModel('Kasse', 'Anna', 'Beat', false)).isValid()).toBe(true);
  });
});

describe('vaultTrusteeChangeApproveValidations', () => {
  it('a proposer with new keys: invalid until the fingerprint is shown and compared', () => {
    const m = { ...newVaultTrusteeChangeApproveFormModel('c1', true, ''), confirmed: true };
    expect(vaultTrusteeChangeApproveValidations(m).hasErrors('compared')).toBe(true);
    expect(vaultTrusteeChangeApproveValidations(m).hasErrors('proposerFingerprint')).toBe(true);
    expect(vaultTrusteeChangeApproveValidations({ ...m, compared: true }).hasErrors('proposerFingerprint')).toBe(true);
    expect(vaultTrusteeChangeApproveValidations({ ...m, compared: true, proposerFingerprint: '12345' }).isValid()).toBe(true);
    expect(vaultTrusteeChangeApproveValidations({ ...newVaultTrusteeChangeApproveFormModel('c1'), confirmed: true }).isValid()).toBe(true);
  });

  it('the approve form is invalid until confirmed', () => {
    const m = newVaultTrusteeChangeApproveFormModel('c1');
    expect(m).toEqual({ changeKey: 'c1', confirmed: false, proposerNewKeys: false, proposerFingerprint: '', compared: false });
    expect(vaultTrusteeChangeApproveValidations(m).hasErrors('confirmed')).toBe(true);
    expect(vaultTrusteeChangeApproveValidations({ ...m, confirmed: true }).isValid()).toBe(true);
  });
});
