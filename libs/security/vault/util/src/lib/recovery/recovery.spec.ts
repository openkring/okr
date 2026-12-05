import { describe, expect, it } from 'vitest';
import { VaultModel, VaultRecoveryModel } from '@okr/shared-models';

import { VaultCryptoError } from '../crypto/errors';
import { createAccountKeys } from '../keys/account-keys';
import { createBackupKey, combineBackupKey, openRecoveryApproval, openRecoveryShare, openTrusteeShare, releaseShareTo } from '../backup/backup-key';
import { createVaultKey, grantRecoveryShare } from '../vault/vault-keys';
import { encryptItem, vaultKeyOpensAnItem } from '../vault/items';
import { approvalNeedsTick, approvalTickRefusal, approversOf, checkedRecoveryApprovers, trusteeChangeIsOpen, trusteeChangeProposalRefusal, keysReplacedSince, recoveryApprovers, recoveryIsOpen, recoveryTargetRefusal, trusteeSelectionRefusal, VAULT_MAX_TRUSTEES } from './recovery';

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

describe('signer replaced their keys (R28)', () => {
  const payload = { title: 'x', type: 'login', favorite: false, tags: [], notes: '', fields: {}, custom: [] } as never;

  it('keysReplacedSince: only a replacement strictly after the share date counts', () => {
    expect(keysReplacedSince({ keysReplacedAt: '20261204120000' }, '20261201000000')).toBe(true);
    expect(keysReplacedSince({ keysReplacedAt: '20261201000000' }, '20261201000000')).toBe(false);
    expect(keysReplacedSince({ keysReplacedAt: '20261130000000' }, '20261201000000')).toBe(false);
    expect(keysReplacedSince({}, '20261201000000')).toBe(false);
    expect(keysReplacedSince({ keysReplacedAt: '20261204120000' }, '')).toBe(false);
    expect(keysReplacedSince(undefined, '20261201000000')).toBe(false);
  });

  it('a trustee share from a dealer with replaced keys opens only with dealerKeysReplaced; the parts still combine to the public key', async () => {
    const { dealer, trustees, backup } = await setup();
    const [a, b] = trustees;
    const newDealer = (await createAccountKeys()).keyset;
    const strict = { myShare: backup.trusteeShares[a.personKey], me: a.keyset, myPersonKey: a.personKey, dealerSigningKey: newDealer.publicKeys.signing, tenantId: T };
    await expectKind(openTrusteeShare(strict), 'verify');
    const own = await openTrusteeShare({ ...strict, dealerKeysReplaced: true });
    const rel = { myShare: backup.trusteeShares[b.personKey], me: b.keyset, myPersonKey: b.personKey, requester: a.keyset.publicKeys, dealerSigningKey: newDealer.publicKeys.signing, tenantId: T, requestKey: 'r1' };
    await expectKind(releaseShareTo(rel), 'verify');
    const approval = await releaseShareTo({ ...rel, dealerKeysReplaced: true });
    // approvals stay strict: signed by the trustee, checked with the trustee's key
    await expectKind(openRecoveryApproval({ approval, me: a.keyset, requestKey: 'r1', tenantId: T, trusteeSigningKey: dealer.publicKeys.signing }), 'verify');
    const other = await openRecoveryApproval({ approval, me: a.keyset, requestKey: 'r1', tenantId: T, trusteeSigningKey: b.keyset.publicKeys.signing });
    await expect(combineBackupKey({ shares: [own, other], publicKey: backup.publicKey })).resolves.toBeDefined();
  });

  it('a wrong reconstruction (parts of another backup key) is refused by the public-key match', async () => {
    const a = await setup();
    const b = await setup();
    const [x, y] = b.trustees;
    const p1 = await openTrusteeShare({ myShare: b.backup.trusteeShares[x.personKey], me: x.keyset, myPersonKey: x.personKey, dealerSigningKey: a.dealer.publicKeys.signing, tenantId: T, dealerKeysReplaced: true });
    const p2 = await openTrusteeShare({ myShare: b.backup.trusteeShares[y.personKey], me: y.keyset, myPersonKey: y.personKey, dealerSigningKey: a.dealer.publicKeys.signing, tenantId: T, dealerKeysReplaced: true });
    await expectKind(combineBackupKey({ shares: [p1, p2], publicKey: a.backup.publicKey }), 'verify');
  });

  it('an unsigned _recovery share opens only when its key authenticates an item at the epoch', async () => {
    const { dealer, trustees, backup } = await setup();
    const [a, b] = trustees;
    const own = await openTrusteeShare({ myShare: backup.trusteeShares[a.personKey], me: a.keyset, myPersonKey: a.personKey, dealerSigningKey: dealer.publicKeys.signing, tenantId: T });
    const other = await openTrusteeShare({ myShare: backup.trusteeShares[b.personKey], me: b.keyset, myPersonKey: b.personKey, dealerSigningKey: dealer.publicKeys.signing, tenantId: T });
    const priv = await combineBackupKey({ shares: [own, other], publicKey: backup.publicKey });
    const oldOwner = (await createAccountKeys()).keyset;
    const newOwner = (await createAccountKeys()).keyset;
    const vk = createVaultKey();
    const ctx = { tenantId: T, vaultDocKey: 'v1', keyEpoch: 2 };
    const items = [{ okey: 'i1', ...(await encryptItem(vk, payload, { ...ctx, itemKey: 'i1' })) }];
    const share = await grantRecoveryShare({ vaultKey: vk, backupPublicKey: backup.publicKey, backupKeyId: backup.backupKeyId, granter: oldOwner, granterPersonKey: 'owner', tenantId: T, vaultDocKey: 'v1', keyEpoch: 2 });
    const base = { share, backupPrivate: priv, granterSigningKey: newOwner.publicKeys.signing, tenantId: T, vaultDocKey: 'v1', expectedEpoch: 2, backupKeyId: backup.backupKeyId };
    await expectKind(openRecoveryShare(base), 'verify');
    const opened = await openRecoveryShare({ ...base, confirmUnsigned: (k) => vaultKeyOpensAnItem(k, items, ctx) });
    expect([...opened]).toEqual([...vk]);
    // a planted share (another key) authenticates no item
    const planted = await grantRecoveryShare({ vaultKey: createVaultKey(), backupPublicKey: backup.publicKey, backupKeyId: backup.backupKeyId, granter: oldOwner, granterPersonKey: 'owner', tenantId: T, vaultDocKey: 'v1', keyEpoch: 2 });
    await expectKind(openRecoveryShare({ ...base, share: planted, confirmUnsigned: (k) => vaultKeyOpensAnItem(k, items, ctx) }), 'verify');
    // no item at the epoch: nothing contradicts the key; items of another epoch do not count
    expect(await vaultKeyOpensAnItem(createVaultKey(), [], ctx)).toBe(true);
    expect(await vaultKeyOpensAnItem(createVaultKey(), items, { ...ctx, keyEpoch: 3 })).toBe(true);
    expect(await vaultKeyOpensAnItem(createVaultKey(), items, ctx)).toBe(false);
  });
});

describe('approval ticks and trustee change (§15)', () => {
  const a = { trusteePersonKey: 'pT', wrapped: {} as never, signature: 's', at: '20261205110000' };
  const fp = '123456789012345678901234567890';
  it('checkedRecoveryApprovers counts only approvals with checkedAt', () => {
    const r = { requestedBy: 'pR', approvals: [{ ...a, trusteePersonKey: 'pT1' }, { ...a, trusteePersonKey: 'pT2', checkedAt: '20261205120000' }] };
    expect(checkedRecoveryApprovers(r, ['pT1', 'pT2'])).toEqual(['pT2']);
    expect(recoveryApprovers(r, ['pT1', 'pT2'])).toEqual(['pT1', 'pT2']);
    expect(approversOf(r.approvals, 'pT2', ['pT1', 'pT2'], true)).toEqual([]);
    expect(approversOf(undefined, 'x', [])).toEqual([]);
  });
  it('approvalNeedsTick: personal vault or new keys', () => {
    const base = { requesterKeys: undefined, requestCreatedAt: '20261205090000', today: '20261205' };
    expect(approvalNeedsTick({ ...base, ownerKind: 'person' })).toBe(true);
    expect(approvalNeedsTick({ ...base, ownerKind: 'group' })).toBe(false);
    expect(approvalNeedsTick({ ...base, ownerKind: 'group', requesterKeys: { keysReplacedAt: '20261204100000' } as never })).toBe(true);
  });
  it('approvalTickRefusal', () => {
    expect(approvalTickRefusal({ approval: { ...a, spokeInPerson: false }, needsTick: true, requesterFingerprint: fp })).toBe('spokeInPerson');
    expect(approvalTickRefusal({ approval: { ...a, spokeInPerson: true, shownFingerprint: 'x' }, needsTick: true, requesterFingerprint: fp })).toBe('fingerprint');
    expect(approvalTickRefusal({ approval: { ...a, spokeInPerson: true, shownFingerprint: fp }, needsTick: true, requesterFingerprint: fp })).toBeUndefined();
    expect(approvalTickRefusal({ approval: a, needsTick: false, requesterFingerprint: fp })).toBeUndefined();
  });
  it('trusteeChangeIsOpen', () => {
    expect(trusteeChangeIsOpen({ state: 'open', expiresAt: '20261210000000' }, '20261205000000')).toBe(true);
    expect(trusteeChangeIsOpen({ state: 'open', expiresAt: '20261201000000' }, '20261205000000')).toBe(false);
    expect(trusteeChangeIsOpen({ state: 'done' as never, expiresAt: '20261210000000' }, '20261205000000')).toBe(false);
  });
  it('trusteeChangeProposalRefusal', () => {
    const ok = { isAdmin: true, me: 'p1', current: { trusteePersonKeys: ['p1', 'p2', 'p3'], threshold: 2 }, trustees: ['p1', 'p2', 'p4'], threshold: 2, openChange: false };
    expect(trusteeChangeProposalRefusal({ ...ok, isAdmin: false })).toBe('notAdmin');
    expect(trusteeChangeProposalRefusal({ ...ok, me: 'pX' })).toBe('notTrustee');
    expect(trusteeChangeProposalRefusal({ ...ok, trustees: Array.from({ length: 11 }, (_, i) => 'p' + i) })).toBe('trustees');
    expect(trusteeChangeProposalRefusal({ ...ok, trustees: ok.current.trusteePersonKeys, threshold: ok.current.threshold })).toBe('unchanged');
    expect(trusteeChangeProposalRefusal({ ...ok, openChange: true })).toBe('changeOpen');
    expect(trusteeChangeProposalRefusal(ok)).toBeUndefined();
  });
});
