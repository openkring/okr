import { describe, expect, it } from 'vitest';
import { VaultModel, VaultRecoveryModel } from '@okr/shared-models';

import { VaultCryptoError } from '../crypto/errors';
import { createAccountKeys } from '../keys/account-keys';
import { createBackupKey, combineBackupKey, openRecoveryApproval, openRecoveryShare, openTrusteeShare, releaseShareTo } from '../backup/backup-key';
import { createVaultKey, grantRecoveryShare } from '../vault/vault-keys';
import { recoveryApprovers, recoveryIsOpen, recoveryTargetRefusal, trusteeSelectionRefusal, VAULT_MAX_TRUSTEES } from './recovery';

const T = 't1';

async function expectKind(p: Promise<unknown>, kind: string) {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof VaultCryptoError && e.kind === kind);
}

async function setup() {
  const dealer = (await createAccountKeys()).keyset;
  const trustees = await Promise.all([0, 1].map(async (i) => ({ personKey: 'tr' + i, keyset: (await createAccountKeys()).keyset })));
  const backup = await createBackupKey({
    trustees: trustees.map((t) => ({ personKey: t.personKey, publicKeys: t.keyset.publicKeys })), threshold: 2, dealer, dealerPersonKey: 'dealer', tenantId: T,
  });
  return { dealer, trustees, backup };
}

describe('recovery crypto', () => {
  it('a trustee opens their own share (dealer-signed) and with one released share rebuilds the key; the recovery share opens', async () => {
    const { dealer, trustees, backup } = await setup();
    const [a, b] = trustees;
    const own = await openTrusteeShare({ myShare: backup.trusteeShares[a.personKey], me: a.keyset, myPersonKey: a.personKey, dealerSigningKey: dealer.publicKeys.signing, tenantId: T });
    const approval = await releaseShareTo({
      myShare: backup.trusteeShares[b.personKey], me: b.keyset, myPersonKey: b.personKey, requester: a.keyset.publicKeys, dealerSigningKey: dealer.publicKeys.signing, tenantId: T, requestKey: 'r1',
    });
    const other = await openRecoveryApproval({ approval, me: a.keyset, requestKey: 'r1', tenantId: T, trusteeSigningKey: b.keyset.publicKeys.signing });
    const priv = await combineBackupKey({ shares: [own, other], publicKey: backup.publicKey });
    const vk = createVaultKey();
    const share = await grantRecoveryShare({ vaultKey: vk, backupPublicKey: backup.publicKey, backupKeyId: backup.backupKeyId, granter: dealer, granterPersonKey: 'dealer', tenantId: T, vaultDocKey: 'v1', keyEpoch: 3 });
    const opened = await openRecoveryShare({ share, backupPrivate: priv, granterSigningKey: dealer.publicKeys.signing, tenantId: T, vaultDocKey: 'v1', expectedEpoch: 3, backupKeyId: backup.backupKeyId });
    expect([...opened]).toEqual([...vk]);
    // wrong granter, wrong epoch, wrong backup key id: refused before anything is unwrapped
    await expectKind(openRecoveryShare({ share, backupPrivate: priv, granterSigningKey: a.keyset.publicKeys.signing, tenantId: T, vaultDocKey: 'v1', expectedEpoch: 3, backupKeyId: backup.backupKeyId }), 'verify');
    await expectKind(openRecoveryShare({ share, backupPrivate: priv, granterSigningKey: dealer.publicKeys.signing, tenantId: T, vaultDocKey: 'v1', expectedEpoch: 2, backupKeyId: backup.backupKeyId }), 'verify');
    await expectKind(openRecoveryShare({ share, backupPrivate: priv, granterSigningKey: dealer.publicKeys.signing, tenantId: T, vaultDocKey: 'v1', expectedEpoch: 3, backupKeyId: 'other' }), 'verify');
  });

  it('a trustee share not signed by the dealer is refused', async () => {
    const { trustees, backup } = await setup();
    const [a, b] = trustees;
    await expectKind(openTrusteeShare({ myShare: backup.trusteeShares[a.personKey], me: a.keyset, myPersonKey: a.personKey, dealerSigningKey: b.keyset.publicKeys.signing, tenantId: T }), 'verify');
  });
});

describe('recovery rules', () => {
  const personal = Object.assign(new VaultModel(T), { okey: 'v1', ownerKind: 'person', ownerKey: 'owner', memberPersonKeys: ['owner'] }) as VaultModel;
  const office = Object.assign(new VaultModel(T), { okey: 'v2', ownerKind: 'responsibility', ownerKey: 'r1', memberPersonKeys: ['m1', 'm2'] }) as VaultModel;

  it('personal vault: only the owner is a target; office vault: a current member', () => {
    expect(recoveryTargetRefusal(personal, 'owner')).toBeUndefined();
    expect(recoveryTargetRefusal(personal, 'someoneElse')).toBe('recoveryTarget');
    expect(recoveryTargetRefusal({ ...personal, memberPersonKeys: [] }, 'owner')).toBe('recoveryTarget');
    expect(recoveryTargetRefusal(office, 'm2')).toBeUndefined();
    expect(recoveryTargetRefusal(office, 'tr0')).toBe('recoveryTarget');
    expect(recoveryTargetRefusal(office, '_recovery')).toBe('recoveryTarget');
  });

  it('trustee selection: 2 to 10 distinct persons, threshold 2 … n', () => {
    expect(trusteeSelectionRefusal(['a', 'b'], 2)).toBeUndefined();
    expect(trusteeSelectionRefusal(['a'], 2)).toBe('trustees');
    expect(trusteeSelectionRefusal(['a', 'a'], 2)).toBe('trustees');
    expect(trusteeSelectionRefusal(['a', 'b', 'c'], 1)).toBe('trustees');
    expect(trusteeSelectionRefusal(['a', 'b', 'c'], 4)).toBe('trustees');
    expect(trusteeSelectionRefusal(Array.from({ length: VAULT_MAX_TRUSTEES + 1 }, (_, i) => 'p' + i), 2)).toBe('trustees');
  });

  it('approvers: distinct current trustees other than the requester; open = state open and not expired', () => {
    const r = Object.assign(new VaultRecoveryModel(T), {
      requestedBy: 'tr0', state: 'open', expiresAt: '20261211120000',
      approvals: [{ trusteePersonKey: 'tr1' }, { trusteePersonKey: 'tr1' }, { trusteePersonKey: 'tr0' }, { trusteePersonKey: 'gone' }, { trusteePersonKey: 'tr2' }],
    }) as VaultRecoveryModel;
    expect(recoveryApprovers(r, ['tr0', 'tr1', 'tr2'])).toEqual(['tr1', 'tr2']);
    expect(recoveryIsOpen(r, '20261204120000')).toBe(true);
    expect(recoveryIsOpen(r, '20261211120001')).toBe(false);
    expect(recoveryIsOpen({ ...r, state: 'done' }, '20261204120000')).toBe(false);
  });
});
