import { describe, expect, it } from 'vitest';
import { unwrapWith } from '../crypto/ecies';
import { vaultAad } from '../crypto/encoding';
import { VaultCryptoError, VaultRecoveryShareError } from '../crypto/errors';
import { createAccountKeys } from '../keys/account-keys';
import { createVaultKey, grantRecoveryShare } from '../vault/vault-keys';
import { fromB64 } from '../crypto/encoding';
import { UserKeysModel, VaultBackupKeyModel } from '@okr/shared-models';
import {
  backupKeyDocOf, backupKeySigningBytes, backupKeyTrust, combineBackupKey, createBackupKey, openRecoveryApproval, openRecoveryShare, openTrusteeShare, releaseShareTo,
  replaceBackupKeyFromParts, replaceBackupKeyWith, reshareBackupKey, signBackupKeyDoc, signBackupKeyProof, verifyBackupKeyDoc, verifyBackupKeyProof,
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
      const mk = (granter = ctx.dealer, keyId = ctx.backup.backupKeyId, pub = ctx.backup.publicKey, epoch = 3, vaultDocKey = V) =>
        grantRecoveryShare({
          vaultKey: createVaultKey(), backupPublicKey: pub, backupKeyId: keyId,
          granter, granterPersonKey: 'dealer', tenantId: T, vaultDocKey, keyEpoch: epoch,
        });
      const nt = await Promise.all(['n0', 'n1'].map(async (personKey) => ({ personKey, publicKeys: (await createAccountKeys()).keyset.publicKeys })));
      const run = (share: Awaited<ReturnType<typeof mk>>, over: { expectedEpoch?: number; oldPrivate?: CryptoKey } = {}) =>
        reshareBackupKey({
          oldPrivate: over.oldPrivate ?? oldPrivate, oldPublicKey: ctx.backup.publicKey, oldBackupKeyId: ctx.backup.backupKeyId,
          recoveryShares: [{ vaultDocKey: V, share, expectedEpoch: over.expectedEpoch ?? 3, granterSigningKey: ctx.dealer.publicKeys.signing }],
          newTrustees: nt, threshold: 2, dealer: ctx.dealer, dealerPersonKey: 'dealer', tenantId: T,
        });
      const runMany = (shares: { vaultDocKey: string; share: Awaited<ReturnType<typeof mk>> }[], dropUntrusted?: boolean) =>
        reshareBackupKey({
          oldPrivate, oldPublicKey: ctx.backup.publicKey, oldBackupKeyId: ctx.backup.backupKeyId,
          recoveryShares: shares.map(({ vaultDocKey, share }) => ({ vaultDocKey, share, expectedEpoch: 3, granterSigningKey: ctx.dealer.publicKeys.signing })),
          newTrustees: nt, threshold: 2, dealer: ctx.dealer, dealerPersonKey: 'dealer', tenantId: T, dropUntrusted,
        });
      return { mk, run, runMany };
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

    it('names the vault of an untrusted share (VaultRecoveryShareError)', async () => {
      const { mk, run } = await prep();
      const outsider = (await createAccountKeys()).keyset;
      await expect(run(await mk(outsider))).rejects.toSatisfy((e: unknown) => e instanceof VaultRecoveryShareError && e.vaultDocKey === V && e.kind === 'verify');
    });

    it('names the vault of a signed share that does not open (garbled)', async () => {
      const { mk, run } = await prep();
      // wrapped to another backup key under the right id and a valid granter signature: it does not open
      const other = await createBackupKey({
        trustees: await Promise.all(['x0', 'x1'].map(async (personKey) => ({ personKey, publicKeys: (await createAccountKeys()).keyset.publicKeys }))),
        threshold: 2, dealer: (await createAccountKeys()).keyset, dealerPersonKey: 'x', tenantId: T,
      });
      await expect(run(await mk(undefined, undefined, other.publicKey))).rejects.toSatisfy((e: unknown) => e instanceof VaultRecoveryShareError && e.vaultDocKey === V);
    });

    it('§15.3 skip-and-drop: with dropUntrusted a forged or garbled share is left out and named, the rest re-wrapped', async () => {
      const { mk, runMany } = await prep();
      const outsider = (await createAccountKeys()).keyset;
      const other = await createBackupKey({
        trustees: await Promise.all(['x0', 'x1'].map(async (personKey) => ({ personKey, publicKeys: (await createAccountKeys()).keyset.publicKeys }))),
        threshold: 2, dealer: (await createAccountKeys()).keyset, dealerPersonKey: 'x', tenantId: T,
      });
      // a forged share (outsider's signature) fails the trust check, a garbled one (sealed to another key) does not open
      const shares = [
        { vaultDocKey: V, share: await mk() },
        { vaultDocKey: 'forged', share: await mk(outsider, undefined, undefined, 3, 'forged') },
        { vaultDocKey: 'garbled', share: await mk(undefined, undefined, other.publicKey, 3, 'garbled') },
      ];
      await expect(runMany(shares)).rejects.toSatisfy((e: unknown) => e instanceof VaultRecoveryShareError && e.vaultDocKey === 'forged');
      await expect(runMany(shares.filter((x) => x.vaultDocKey !== 'forged'))).rejects.toSatisfy((e: unknown) => e instanceof VaultRecoveryShareError && e.vaultDocKey === 'garbled');
      const out = await runMany(shares, true);
      expect(out.rewrapped.map((x) => x.vaultDocKey)).toEqual([V]);
      expect(out.dropped.sort()).toEqual(['forged', 'garbled']);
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
    dealerPersonKey: 'pDealer',
    ...patch,
  });

  it('builds the canonical string', () => {
    expect(new TextDecoder().decode(backupKeySigningBytes(doc()))).toBe('vault:v1:backupkey|t1|new-id|P-256|xx|yy|2|a,b,c|pDealer');
  });

  it('rejects "|" and "," inside fields and a non-integer threshold', async () => {
    for (const bad of [doc({ tenantId: 't|1' }), doc({ backupKeyId: 'a,b' }), doc({ trusteePersonKeys: ['a,b'] }), doc({ trusteePersonKeys: ['a|b'] }),
      doc({ publicKey: { crv: 'P-256', x: 'x|', y: 'y' } }), doc({ threshold: 1.5 }), doc({ trusteePersonKeys: [''] }),
      doc({ dealerPersonKey: 'p|d' }), doc({ dealerPersonKey: 'p,d' }), doc({ dealerPersonKey: '' })]) {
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

/** openTrusteeShare of the given trustees (they open their own parts). */
async function openParts(ctx: Awaited<ReturnType<typeof setup>>, idx: number[]) {
  return Promise.all(idx.map((i) => openTrusteeShare({
    myShare: ctx.backup.trusteeShares[ctx.trustees[i].personKey], me: ctx.trustees[i].keyset, myPersonKey: ctx.trustees[i].personKey,
    dealerSigningKey: ctx.dealer.publicKeys.signing, tenantId: T,
  })));
}

describe('§15 dealer signature, change approvals, renewal from a rebuilt key', () => {
  const pub = { kty: 'EC', crv: 'P-256', x: 'xx', y: 'yy' };
  const doc = { tenantId: T, backupKeyId: 'bk1', publicKey: pub, threshold: 2, trusteePersonKeys: ['pT1', 'pT2'], dealerPersonKey: 'pDealer' };

  it('backupKeySigningBytes ends with the dealer', () => {
    expect(new TextDecoder().decode(backupKeySigningBytes(doc))).toMatch(/\|pDealer$/);
  });

  it('a dealer-signed doc verifies, a changed trustee list or threshold does not', async () => {
    const dealer = (await createAccountKeys()).keyset;
    const sig = await signBackupKeyDoc(dealer, doc);
    expect(await verifyBackupKeyDoc(dealer.publicKeys.signing, doc, sig)).toBe(true);
    expect(await verifyBackupKeyDoc(dealer.publicKeys.signing, { ...doc, trusteePersonKeys: ['pT1', 'pX'] }, sig)).toBe(false);
    expect(await verifyBackupKeyDoc(dealer.publicKeys.signing, { ...doc, threshold: 3 }, sig)).toBe(false);
    expect(await verifyBackupKeyDoc(dealer.publicKeys.signing, { ...doc, tenantId: 'a|b' }, sig)).toBe(false); // never throws
  });

  it('backupKeyDocOf takes the tenant from okey', () => {
    const b = Object.assign(new VaultBackupKeyModel(T), { okey: T, backupKeyId: 'bk1', publicKey: pub, threshold: 2, trusteePersonKeys: ['pT1', 'pT2'], dealerPersonKey: 'pDealer' });
    expect(backupKeyDocOf(b)).toEqual(doc);
  });

  it('backupKeyTrust: verified or invalid — no signature is invalid (no unsigned state)', async () => {
    const dealer = (await createAccountKeys()).keyset;
    const dealerKeys = Object.assign(new UserKeysModel(T), { okey: 'pDealer', signingPublicKey: dealer.publicKeys.signing });
    const otherPub = { ...pub, x: 'other' };
    const b = Object.assign(new VaultBackupKeyModel(T), {
      okey: T, backupKeyId: 'bk1', publicKey: pub, threshold: 2, trusteePersonKeys: ['pT1', 'pT2'], dealerPersonKey: 'pDealer',
      dealerSignature: await signBackupKeyDoc(dealer, doc),
    });
    expect(await backupKeyTrust({ ...b, dealerSignature: '' }, dealerKeys)).toBe('invalid');
    expect(await backupKeyTrust(b, dealerKeys)).toBe('verified');
    expect(await backupKeyTrust({ ...b, publicKey: otherPub }, dealerKeys)).toBe('invalid');
    expect(await backupKeyTrust(b, undefined)).toBe('invalid');
  });

  it('backupKeyTrust: a signature the dealer\'s replaced keys no longer check is invalid, whatever updatedAt says', async () => {
    const dealer = (await createAccountKeys()).keyset;
    const replaced = (await createAccountKeys()).keyset; // the dealer's new keys: the old signature no longer checks
    const b = Object.assign(new VaultBackupKeyModel(T), {
      okey: T, backupKeyId: 'bk1', publicKey: pub, threshold: 2, trusteePersonKeys: ['pT1', 'pT2'], dealerPersonKey: 'pDealer',
      dealerSignature: await signBackupKeyDoc(dealer, doc), updatedAt: '20261201120000',
    });
    const newKeys = (keysReplacedAt: string) => Object.assign(new UserKeysModel(T), { okey: 'pDealer', signingPublicKey: replaced.publicKeys.signing, keysReplacedAt });
    // updatedAt is not signed: a forger could set it to any date, so it never turns a failed signature into trust
    expect(await backupKeyTrust(b, newKeys('20261202080000'))).toBe('invalid');
    expect(await backupKeyTrust({ ...b, updatedAt: '20000101000000' }, newKeys('20261202080000'))).toBe('invalid');
    expect(await backupKeyTrust(b, newKeys('20261130080000'))).toBe('invalid');
  });

  it('createBackupKey returns a dealerSignature that verifies', async () => {
    const { dealer, trustees, backup } = await setup(3, 2);
    const doc = { tenantId: T, backupKeyId: backup.backupKeyId, publicKey: backup.publicKey, threshold: 2, trusteePersonKeys: trustees.map((t) => t.personKey), dealerPersonKey: 'dealer' };
    expect(backup.dealerSignature).not.toBe('');
    expect(await verifyBackupKeyDoc(dealer.publicKeys.signing, doc, backup.dealerSignature)).toBe(true);
    expect(await verifyBackupKeyDoc(dealer.publicKeys.signing, { ...doc, threshold: 3 }, backup.dealerSignature)).toBe(false);
    expect(await verifyBackupKeyDoc(dealer.publicKeys.signing, { ...doc, dealerPersonKey: 'other' }, backup.dealerSignature)).toBe(false);
  });

  it('a trustee-change approval does not open as a recovery approval of the same key', async () => {
    const ctx = await setup();
    const requester = (await createAccountKeys()).keyset;
    const base = {
      myShare: ctx.backup.trusteeShares['tr0'], me: ctx.trustees[0].keyset, myPersonKey: 'tr0', requester: requester.publicKeys,
      dealerSigningKey: ctx.dealer.publicKeys.signing, tenantId: T,
    };
    const open = { me: requester, tenantId: T, trusteeSigningKey: ctx.trustees[0].keyset.publicKeys.signing };
    const a = await releaseShareTo({ ...base, requestKey: 'k1', purpose: 'trusteeChange' });
    await expect(openRecoveryApproval({ ...open, approval: a, requestKey: 'k1' })).rejects.toMatchObject({ kind: 'verify' });
    await expect(openRecoveryApproval({ ...open, approval: a, requestKey: 'k1', purpose: 'trusteeChange' })).resolves.toHaveLength(33); // F1: a Shamir part is secret length + 1
    // and the other way round
    const r = await releaseShareTo({ ...base, requestKey: 'k1' });
    await expect(openRecoveryApproval({ ...open, approval: r, requestKey: 'k1', purpose: 'trusteeChange' })).rejects.toMatchObject({ kind: 'verify' });
    await expect(openRecoveryApproval({ ...open, approval: r, requestKey: 'k1', purpose: 'recovery' })).resolves.toHaveLength(33);
  });

  it('releaseShareTo carries spokeInPerson and shownFingerprint only when given', async () => {
    const ctx = await setup();
    const requester = (await createAccountKeys()).keyset;
    const base = {
      myShare: ctx.backup.trusteeShares['tr0'], me: ctx.trustees[0].keyset, myPersonKey: 'tr0', requester: requester.publicKeys,
      dealerSigningKey: ctx.dealer.publicKeys.signing, tenantId: T, requestKey: 'k1',
    };
    const a = await releaseShareTo({ ...base, spokeInPerson: true, shownFingerprint: '123456789012345678901234567890' });
    expect(a.spokeInPerson).toBe(true);
    expect(a.shownFingerprint).toBe('123456789012345678901234567890');
    const b = await releaseShareTo(base);
    expect('spokeInPerson' in b).toBe(false);
    expect('shownFingerprint' in b).toBe(false);
  });

  it('replaceBackupKeyWith = replaceBackupKeyFromParts for the same old key', async () => {
    const ctx = await setup(3, 2);
    const parts = await openParts(ctx, [0, 1]);
    const newTrustees = await Promise.all(['n0', 'n1'].map(async (personKey) => ({ personKey, publicKeys: (await createAccountKeys()).keyset.publicKeys })));
    const rep = { oldPublicKey: ctx.backup.publicKey, oldBackupKeyId: ctx.backup.backupKeyId, recoveryShares: [], newTrustees, threshold: 2, dealer: ctx.dealer, dealerPersonKey: 'dealer', tenantId: T };
    const viaParts = await replaceBackupKeyFromParts({ ...rep, parts: parts.map((p) => p.slice()) });
    const viaKey = await replaceBackupKeyWith({ ...rep, oldPrivate: await combineBackupKey({ shares: parts, publicKey: ctx.backup.publicKey }) });
    for (const x of [viaParts, viaKey]) {
      expect(await verifyBackupKeyProof(ctx.backup.publicKey, x.newBackupKey, x.proof)).toBe(true);
      expect(x.newBackupKey.trusteePersonKeys).toEqual(newTrustees.map((t) => t.personKey));
      expect(x.newBackupKey.dealerPersonKey).toBe('dealer');
      expect(await verifyBackupKeyDoc(ctx.dealer.publicKeys.signing, x.newBackupKey, x.dealerSignature)).toBe(true);
    }
    expect(viaKey.newBackupKey.backupKeyId).not.toBe(ctx.backup.backupKeyId);
  });

  async function reshareCtx() {
    const ctx = await setup();
    const oldPrivate = await combineBackupKey({ shares: await openParts(ctx, [0, 1]), publicKey: ctx.backup.publicKey });
    const newTrustees = await Promise.all(['n0', 'n1'].map(async (personKey) => ({ personKey, publicKeys: (await createAccountKeys()).keyset.publicKeys })));
    const r = {
      oldPrivate, oldPublicKey: ctx.backup.publicKey, oldBackupKeyId: ctx.backup.backupKeyId,
      newTrustees, threshold: 2, dealer: ctx.dealer, dealerPersonKey: 'dealer', tenantId: T,
    };
    const grantTo = { vaultKey: createVaultKey(), backupPublicKey: ctx.backup.publicKey, backupKeyId: ctx.backup.backupKeyId, granter: ctx.dealer, granterPersonKey: 'dealer', tenantId: T, vaultDocKey: V };
    return { ctx, r, grantTo };
  }

  it('reshare re-wraps an unsigned share only with granterKeysReplaced', async () => {
    const { ctx, r, grantTo } = await reshareCtx();
    const oldGranter = (await createAccountKeys()).keyset; // the granter's keys before they replaced them
    const share = await grantRecoveryShare({ ...grantTo, granter: oldGranter, keyEpoch: 3 });
    const badSig = { vaultDocKey: V, share, expectedEpoch: 3, granterSigningKey: ctx.dealer.publicKeys.signing };
    await expect(reshareBackupKey({ ...r, recoveryShares: [badSig] })).rejects.toMatchObject({ kind: 'verify' });
    await expect(reshareBackupKey({ ...r, recoveryShares: [{ ...badSig, granterKeysReplaced: true }] })).resolves.toBeTruthy();
    // the flag does not lift the epoch / backup key checks
    await expect(reshareBackupKey({ ...r, recoveryShares: [{ ...badSig, expectedEpoch: 2, granterKeysReplaced: true }] })).rejects.toMatchObject({ kind: 'verify' });
  });

  it('reshare refuses a share without a granter signing key unless granterKeysReplaced', async () => {
    const { r, grantTo } = await reshareCtx();
    const share = await grantRecoveryShare({ ...grantTo, keyEpoch: 3 }); // validly signed, but the granter's key is unreadable
    const noKey = { vaultDocKey: V, share, expectedEpoch: 3 };
    await expect(reshareBackupKey({ ...r, recoveryShares: [noKey] })).rejects.toMatchObject({ kind: 'verify' });
    await expect(reshareBackupKey({ ...r, recoveryShares: [{ ...noKey, granterKeysReplaced: true }] })).resolves.toBeTruthy();
  });

  it('re-wrapped recovery shares keep previousKeys', async () => {
    const chain = [{ keyEpoch: 2, box: { iv: 'aXY', ct: 'Y3Q' } }];
    const { ctx, r, grantTo } = await reshareCtx();
    const share = { ...(await grantRecoveryShare({ ...grantTo, keyEpoch: 3 })), previousKeys: chain };
    const out = await reshareBackupKey({ ...r, recoveryShares: [{ vaultDocKey: V, share, expectedEpoch: 3, granterSigningKey: ctx.dealer.publicKeys.signing }] });
    expect(out.rewrapped[0].share.previousKeys).toEqual(chain);
  });
});
