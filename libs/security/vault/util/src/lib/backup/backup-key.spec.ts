import { describe, expect, it } from 'vitest';
import { unwrapWith } from '../crypto/ecies';
import { vaultAad } from '../crypto/encoding';
import { VaultCryptoError } from '../crypto/errors';
import { createAccountKeys } from '../keys/account-keys';
import { createVaultKey, grantRecoveryShare } from '../vault/vault-keys';
import { fromB64 } from '../crypto/encoding';
import {
  backupKeySigningBytes, combineBackupKey, createBackupKey, openRecoveryApproval, openRecoveryShare, openTrusteeShare, releaseShareTo, replaceBackupKeyFromParts,
  reshareBackupKey, signBackupKeyProof, verifyBackupKeyProof,
} from './backup-key';

const T = 't1';
const V = 'v1';

async function expectKind(p: Promise<unknown>, kind: string) {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof VaultCryptoError && e.kind === kind);
}

async function setup(n = 3, threshold = 2) {
  const dealer = (await createAccountKeys()).keyset;
  const trustees = await Promise.all(
    Array.from({ length: n }, async (_, i) => ({ personKey: 'tr' + i, keyset: (await createAccountKeys()).keyset })),
  );
  const backup = await createBackupKey({
    trustees: trustees.map((t) => ({ personKey: t.personKey, publicKeys: t.keyset.publicKeys })),
    threshold,
    dealer,
    dealerPersonKey: 'dealer',
    tenantId: T,
  });
  return { dealer, trustees, backup };
}

/** A trustee releases their share to the requester; the requester opens it. */
async function release(ctx: Awaited<ReturnType<typeof setup>>, i: number, requester: Awaited<ReturnType<typeof createAccountKeys>>['keyset']) {
  const tr = ctx.trustees[i];
  const approval = await releaseShareTo({
    myShare: ctx.backup.trusteeShares[tr.personKey],
    me: tr.keyset,
    myPersonKey: tr.personKey,
    requester: requester.publicKeys,
    dealerSigningKey: ctx.dealer.publicKeys.signing,
    tenantId: T,
    requestKey: 'req1',
  });
  return openRecoveryApproval({ approval, me: requester, requestKey: 'req1', tenantId: T, trusteeSigningKey: tr.keyset.publicKeys.signing });
}

describe('backup key', () => {
  it('any two of three shares rebuild a key that opens a recovery share', async () => {
    const ctx = await setup();
    const vk = createVaultKey();
    const share = await grantRecoveryShare({
      vaultKey: vk, backupPublicKey: ctx.backup.publicKey, backupKeyId: ctx.backup.backupKeyId,
      granter: ctx.dealer, granterPersonKey: 'dealer', tenantId: T, vaultDocKey: V, keyEpoch: 1,
    });
    const requester = (await createAccountKeys()).keyset;
    const shares = await Promise.all([0, 1, 2].map((i) => release(ctx, i, requester)));
    for (const pair of [[0, 1], [1, 2], [0, 2]]) {
      const priv = await combineBackupKey({ shares: pair.map((i) => shares[i]), publicKey: ctx.backup.publicKey });
      const opened = await unwrapWith(priv, share.wrapped, vaultAad({ tenantId: T, vaultKey: V, slot: 'share:_recovery', keyEpoch: 1 }));
      expect(Array.from(opened)).toEqual(Array.from(vk));
    }
    expect(fromB64(ctx.backup.backupKeyId)).toHaveLength(16);
  });

  it('one share alone does not open', async () => {
    const ctx = await setup();
    const requester = (await createAccountKeys()).keyset;
    const s = await release(ctx, 0, requester);
    await expectKind(combineBackupKey({ shares: [s], publicKey: ctx.backup.publicKey }), 'verify');
  });

  it('shares of another backup key do not combine', async () => {
    const a = await setup();
    const b = await setup();
    const requester = (await createAccountKeys()).keyset;
    const sa = await release(a, 0, requester);
    const sb = await release(b, 1, requester);
    await expectKind(combineBackupKey({ shares: [sa, sb], publicKey: a.backup.publicKey }), 'verify');
  });

  it('threshold below 2 or above n throws', async () => {
    await expect(setup(3, 1)).rejects.toSatisfy((e: unknown) => e instanceof VaultCryptoError && e.kind === 'format');
    await expect(setup(3, 4)).rejects.toSatisfy((e: unknown) => e instanceof VaultCryptoError && e.kind === 'format');
  });

  it('rejects a share not signed by the dealer', async () => {
    const ctx = await setup();
    const other = (await createAccountKeys()).keyset;
    const requester = (await createAccountKeys()).keyset;
    await expectKind(
      releaseShareTo({
        myShare: ctx.backup.trusteeShares['tr0'], me: ctx.trustees[0].keyset, myPersonKey: 'tr0', requester: requester.publicKeys,
        dealerSigningKey: other.publicKeys.signing, tenantId: T, requestKey: 'req1',
      }),
      'verify',
    );
  });

  it('an approval signed by a non-trustee key fails verify', async () => {
    const ctx = await setup();
    const requester = (await createAccountKeys()).keyset;
    const approval = await releaseShareTo({
      myShare: ctx.backup.trusteeShares['tr0'], me: ctx.trustees[0].keyset, myPersonKey: 'tr0', requester: requester.publicKeys,
      dealerSigningKey: ctx.dealer.publicKeys.signing, tenantId: T, requestKey: 'req1',
    });
    const stranger = (await createAccountKeys()).keyset;
    await expectKind(
      openRecoveryApproval({ approval, me: requester, requestKey: 'req1', tenantId: T, trusteeSigningKey: stranger.publicKeys.signing }),
      'verify',
    );
    await expectKind(
      openRecoveryApproval({ approval, me: requester, requestKey: 'other', tenantId: T, trusteeSigningKey: ctx.trustees[0].keyset.publicKeys.signing }),
      'verify',
    );
  });

  it('reshare moves recovery shares to a new key and new trustees', async () => {
    const ctx = await setup();
    const vk = createVaultKey();
    const share = await grantRecoveryShare({
      vaultKey: vk, backupPublicKey: ctx.backup.publicKey, backupKeyId: ctx.backup.backupKeyId,
      granter: ctx.dealer, granterPersonKey: 'dealer', tenantId: T, vaultDocKey: V, keyEpoch: 3,
    });
    const requester = (await createAccountKeys()).keyset;
    const oldPriv = await combineBackupKey({
      shares: await Promise.all([0, 1].map((i) => release(ctx, i, requester))),
      publicKey: ctx.backup.publicKey,
    });
    const newTrustees = await Promise.all(['n0', 'n1'].map(async (personKey) => ({ personKey, keyset: (await createAccountKeys()).keyset })));
    const { next, rewrapped } = await reshareBackupKey({
      oldPrivate: oldPriv, oldPublicKey: ctx.backup.publicKey, oldBackupKeyId: ctx.backup.backupKeyId,
      recoveryShares: [{ vaultDocKey: V, share, expectedEpoch: 3, granterSigningKey: ctx.dealer.publicKeys.signing }],
      newTrustees: newTrustees.map((t) => ({ personKey: t.personKey, publicKeys: t.keyset.publicKeys })),
      threshold: 2, dealer: ctx.dealer, dealerPersonKey: 'dealer', tenantId: T,
    });
    expect(next.backupKeyId).not.toBe(ctx.backup.backupKeyId);
    expect(rewrapped).toHaveLength(1);
    expect(rewrapped[0].share.backupKeyId).toBe(next.backupKeyId);
    expect(rewrapped[0].share.keyEpoch).toBe(3);

    const nctx = { dealer: ctx.dealer, trustees: newTrustees, backup: next };
    const newPriv = await combineBackupKey({
      shares: await Promise.all([0, 1].map((i) => release(nctx, i, requester))),
      publicKey: next.publicKey,
    });
    const opened = await unwrapWith(newPriv, rewrapped[0].share.wrapped, vaultAad({ tenantId: T, vaultKey: V, slot: 'share:_recovery', keyEpoch: 3 }));
    expect(Array.from(opened)).toEqual(Array.from(vk));
    // the old key no longer opens the re-wrapped share
    await expectKind(unwrapWith(oldPriv, rewrapped[0].share.wrapped, vaultAad({ tenantId: T, vaultKey: V, slot: 'share:_recovery', keyEpoch: 3 })), 'decrypt');
  });

  describe('reshare input checks', () => {
    async function prep() {
      const ctx = await setup();
      const requester = (await createAccountKeys()).keyset;
      const oldPrivate = await combineBackupKey({
        shares: await Promise.all([0, 1].map((i) => release(ctx, i, requester))),
        publicKey: ctx.backup.publicKey,
      });
      const mk = (granter = ctx.dealer, keyId = ctx.backup.backupKeyId, pub = ctx.backup.publicKey, epoch = 3) =>
        grantRecoveryShare({
          vaultKey: createVaultKey(), backupPublicKey: pub, backupKeyId: keyId,
          granter, granterPersonKey: 'dealer', tenantId: T, vaultDocKey: V, keyEpoch: epoch,
        });
      const nt = await Promise.all(['n0', 'n1'].map(async (personKey) => ({ personKey, publicKeys: (await createAccountKeys()).keyset.publicKeys })));
      const run = (share: Awaited<ReturnType<typeof mk>>, over: { expectedEpoch?: number; oldPrivate?: CryptoKey } = {}) =>
        reshareBackupKey({
          oldPrivate: over.oldPrivate ?? oldPrivate, oldPublicKey: ctx.backup.publicKey, oldBackupKeyId: ctx.backup.backupKeyId,
          recoveryShares: [{ vaultDocKey: V, share, expectedEpoch: over.expectedEpoch ?? 3, granterSigningKey: ctx.dealer.publicKeys.signing }],
          newTrustees: nt, threshold: 2, dealer: ctx.dealer, dealerPersonKey: 'dealer', tenantId: T,
        });
      return { mk, run };
    }

    it('rejects a forged recovery share signed by an outsider', async () => {
      const { mk, run } = await prep();
      const outsider = (await createAccountKeys()).keyset;
      await expectKind(run(await mk(outsider)), 'verify');
    });

    it('rejects a share of another backupKeyId', async () => {
      const { mk, run } = await prep();
      await expectKind(run(await mk(undefined, 'other-id')), 'verify');
    });

    it('rejects a share at an old epoch', async () => {
      const { mk, run } = await prep();
      await expectKind(run(await mk(undefined, undefined, undefined, 2)), 'verify');
    });

    it('rejects an oldPrivate that does not match oldPublicKey', async () => {
      const { mk, run } = await prep();
      const random = (await createAccountKeys()).keyset.identity.privateKey;
      await expectKind(run(await mk(), { oldPrivate: random }), 'verify');
    });
  });

  it('rejects duplicate trustees', async () => {
    const dealer = (await createAccountKeys()).keyset;
    const t = (await createAccountKeys()).keyset.publicKeys;
    await expectKind(
      createBackupKey({
        trustees: [{ personKey: 'a', publicKeys: t }, { personKey: 'a', publicKeys: t }, { personKey: 'b', publicKeys: t }],
        threshold: 2, dealer, dealerPersonKey: 'dealer', tenantId: T,
      }),
      'format',
    );
  });

  it('rejects an approval replayed into another tenant', async () => {
    const ctx = await setup();
    const requester = (await createAccountKeys()).keyset;
    const approval = await releaseShareTo({
      myShare: ctx.backup.trusteeShares['tr0'], me: ctx.trustees[0].keyset, myPersonKey: 'tr0', requester: requester.publicKeys,
      dealerSigningKey: ctx.dealer.publicKeys.signing, tenantId: T, requestKey: 'req1',
    });
    await expectKind(
      openRecoveryApproval({ approval, me: requester, requestKey: 'req1', tenantId: 't2', trusteeSigningKey: ctx.trustees[0].keyset.publicKeys.signing }),
      'verify',
    );
  });
});

describe('backup key proof (trustee change, R18)', () => {
  const doc = (patch: Partial<import('./backup-key').BackupKeyDocToSign> = {}) => ({
    tenantId: T,
    backupKeyId: 'new-id',
    publicKey: { kty: 'EC', crv: 'P-256', x: 'xx', y: 'yy' },
    threshold: 2,
    trusteePersonKeys: ['a', 'b', 'c'],
    ...patch,
  });

  it('builds the canonical string', () => {
    expect(new TextDecoder().decode(backupKeySigningBytes(doc()))).toBe('vault:v1:backupkey|t1|new-id|P-256|xx|yy|2|a,b,c');
  });

  it('rejects "|" and "," inside fields and a non-integer threshold', async () => {
    for (const bad of [doc({ tenantId: 't|1' }), doc({ backupKeyId: 'a,b' }), doc({ trusteePersonKeys: ['a,b'] }), doc({ trusteePersonKeys: ['a|b'] }),
      doc({ publicKey: { crv: 'P-256', x: 'x|', y: 'y' } }), doc({ threshold: 1.5 }), doc({ trusteePersonKeys: [''] })]) {
      expect(() => backupKeySigningBytes(bad)).toThrow(VaultCryptoError);
    }
    expect(await verifyBackupKeyProof({ kty: 'EC', crv: 'P-256', x: 'a', y: 'b' }, doc({ tenantId: 't|1' }), 'AAAA')).toBe(false);
  });

  it('the old private key signs, the old public key verifies; another key or a changed doc fails', async () => {
    const ctx = await setup();
    const shares = [await release(ctx, 0, ctx.dealer), await release(ctx, 1, ctx.dealer)];
    const oldPrivate = await combineBackupKey({ shares, publicKey: ctx.backup.publicKey });
    const proof = await signBackupKeyProof(oldPrivate, doc());
    expect(await verifyBackupKeyProof(ctx.backup.publicKey, doc(), proof)).toBe(true);
    expect(await verifyBackupKeyProof(ctx.backup.publicKey, doc({ trusteePersonKeys: ['a', 'b'] }), proof)).toBe(false);
    expect(await verifyBackupKeyProof(ctx.backup.publicKey, doc({ threshold: 3 }), proof)).toBe(false);
    const other = await setup();
    expect(await verifyBackupKeyProof(other.backup.publicKey, doc(), proof)).toBe(false);
  });
});

describe('trustee change core (replaceBackupKeyFromParts, R29)', () => {
  it('signs the proof with the old key, deals signed shares that combine t of n, re-wraps every recovery share, keeps no secret', async () => {
    const ctx = await setup();
    const caller = (await createAccountKeys()).keyset;
    const vks = [createVaultKey(), createVaultKey()];
    const recoveryShares = await Promise.all(['va', 'vb'].map(async (vaultDocKey, i) => ({
      vaultDocKey, expectedEpoch: 1, granterSigningKey: ctx.dealer.publicKeys.signing,
      share: await grantRecoveryShare({ vaultKey: vks[i], backupPublicKey: ctx.backup.publicKey, backupKeyId: ctx.backup.backupKeyId, granter: ctx.dealer, granterPersonKey: 'dealer', tenantId: T, vaultDocKey, keyEpoch: 1 }),
    })));
    const parts = await Promise.all([0, 1].map((i) => release(ctx, i, caller)));
    const newTrustees = await Promise.all(['n0', 'n1', 'n2'].map(async (personKey) => ({ personKey, keyset: (await createAccountKeys()).keyset })));
    const r = await replaceBackupKeyFromParts({
      parts, oldPublicKey: ctx.backup.publicKey, oldBackupKeyId: ctx.backup.backupKeyId, recoveryShares,
      newTrustees: newTrustees.map((t) => ({ personKey: t.personKey, publicKeys: t.keyset.publicKeys })),
      threshold: 2, dealer: caller, dealerPersonKey: 'caller', tenantId: T,
    });
    // the proof verifies with the OLD public key over backupKeySigningBytes(newBackupKey)
    expect(await verifyBackupKeyProof(ctx.backup.publicKey, r.newBackupKey, r.proof)).toBe(true);
    expect(r.newBackupKey.trusteePersonKeys).toEqual(['n0', 'n1', 'n2']);
    expect(r.newBackupKey.threshold).toBe(2);
    // new trustee shares are signed by the caller (strict) and any 2 of 3 rebuild the new key
    const opened = await Promise.all(newTrustees.map((t) => openTrusteeShare({
      myShare: r.trusteeShares[t.personKey], me: t.keyset, myPersonKey: t.personKey, dealerSigningKey: caller.publicKeys.signing, tenantId: T,
    })));
    await expectKind(openTrusteeShare({ myShare: r.trusteeShares['n0'], me: newTrustees[0].keyset, myPersonKey: 'n0', dealerSigningKey: ctx.dealer.publicKeys.signing, tenantId: T }), 'verify');
    let newPriv: CryptoKey | undefined;
    for (const pair of [[0, 1], [1, 2], [0, 2]]) {
      newPriv = await combineBackupKey({ shares: pair.map((i) => opened[i].slice()), publicKey: r.newBackupKey.publicKey });
    }
    await expectKind(combineBackupKey({ shares: [opened[0]], publicKey: r.newBackupKey.publicKey }), 'verify');
    // every vault's recovery share is re-wrapped to the new key, granted by the caller
    expect(Object.keys(r.recoveryShares).sort()).toEqual(['va', 'vb']);
    for (const [i, v] of ['va', 'vb'].entries()) {
      const vk = await openRecoveryShare({
        share: r.recoveryShares[v], backupPrivate: newPriv as CryptoKey, granterSigningKey: caller.publicKeys.signing,
        tenantId: T, vaultDocKey: v, expectedEpoch: 1, backupKeyId: r.newBackupKey.backupKeyId,
      });
      expect([...vk]).toEqual([...vks[i]]);
    }
    // nothing secret leaves: no private JWK member, the parts are zeroed
    expect(JSON.stringify(r)).not.toMatch(/"d":/);
    for (const p of parts) expect(p.every((b) => b === 0)).toBe(true);
  });

  it('parts that do not rebuild the old public key are refused and still zeroed', async () => {
    const a = await setup();
    const b = await setup();
    const caller = (await createAccountKeys()).keyset;
    const parts = await Promise.all([0, 1].map((i) => release(b, i, caller)));
    await expectKind(replaceBackupKeyFromParts({
      parts, oldPublicKey: a.backup.publicKey, oldBackupKeyId: a.backup.backupKeyId, recoveryShares: [],
      newTrustees: a.trustees.map((t) => ({ personKey: t.personKey, publicKeys: t.keyset.publicKeys })),
      threshold: 2, dealer: caller, dealerPersonKey: 'caller', tenantId: T,
    }), 'verify');
    for (const p of parts) expect(p.every((x) => x === 0)).toBe(true);
  });
});
