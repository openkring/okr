import { enforce, omitWhen, staticSuite, test } from 'vest';

import { PFX } from './vault-i18n';

/** The confirm of a pending member (§6.2): what the dialog shows and what the member ticked. */
export interface VaultConfirmFormModel {
  /** the pending person's display name */
  name: string;
  /** the pending person has no account keys yet: nothing can be confirmed now */
  hasKeys: boolean;
  /** their keys are new: the fingerprint must be compared before the confirm */
  needsFingerprint: boolean;
  /** the fingerprint of the pending person's keys, six groups of five digits ('' while computing) */
  fingerprint: string;
  /** «Ich habe den Code verglichen» */
  compared: boolean;
}

export function newVaultConfirmFormModel(name: string, hasKeys: boolean, needsFingerprint: boolean, fingerprint = ''): VaultConfirmFormModel {
  return { name, hasKeys, needsFingerprint, fingerprint, compared: false };
}

export const vaultConfirmValidations = staticSuite((model: VaultConfirmFormModel) => {
  test('hasKeys', PFX + 'validation.confirmNoKeys', () => {
    enforce(model.hasKeys).equals(true);
  });
  omitWhen(!model.needsFingerprint, () => {
    test('compared', PFX + 'validation.confirmCompare', () => {
      enforce(model.compared).equals(true);
    });
    test('fingerprint', PFX + 'validation.confirmFingerprint', () => {
      enforce(model.fingerprint ?? '').isNotEmpty();
    });
  });
});
