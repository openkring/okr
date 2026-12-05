import { describe, expect, it } from 'vitest';
import { VaultItemModel, VAULT_RECOVERY_SHARE_ID } from '@okr/shared-models';
import { generateIdentityKeyPair, unwrapWith } from '../crypto/ecies';
import { importAesKey, seal } from '../crypto/aead';
import { utf8, vaultAad } from '../crypto/encoding';
import { VaultCryptoError } from '../crypto/errors';
import { createAccountKeys } from '../keys/account-keys';
import { ITEM_FIELDS, type VaultItemPayload, type VaultItemType } from './item-types';
import { decryptItem, encryptItem } from './items';
import { rotateItems } from './rotation';
import { createVaultKey, grantRecoveryShare, grantShare, openShare, shareSigningBytes, vaultKeyConfirmedByItems } from './vault-keys';

const T = 't1';
const V = 'v1';
const base = { tenantId: T, vaultDocKey: V };

const payload = (type: VaultItemType): VaultItemPayload => ({
  title: 'Titel ' + type,
  type,
  favorite: false,
  tags: ['a'],
  notes: 'Käse',
  fields: Object.fromEntries(ITEM_FIELDS[type].map((f) => [f.key, 'x-' + f.key])),
  custom: [{ label: 'l', value: 'v', concealed: true }],
});

async function expectKind(p: Promise<unknown>, kind: string) {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof VaultCryptoError && e.kind === kind);
}

describe('I1 — a member share from a granter who replaced their keys', () => {
  it('a failed signature is accepted only when confirmUnsigned confirms the key', async () => {
    const oldGranter = (await createAccountKeys()).keyset;
    const newGranter = (await createAccountKeys()).keyset; // the granter's keys after recovery
    const alice = (await createAccountKeys()).keyset;
    const vk = createVaultKey();
    const share = await grantShare({ vaultKey: vk, recipient: alice.publicKeys, recipientPersonKey: 'alice', granter: oldGranter, granterPersonKey: 'g', keyEpoch: 1, ...base });
    const a = { share, me: alice, myPersonKey: 'alice', granterSigningKey: newGranter.publicKeys.signing, ...base, expectedEpoch: 1 };
    await expectKind(openShare(a), 'verify');
    await expectKind(openShare({ ...a, confirmUnsigned: async () => false }), 'verify');
    const opened = await openShare({ ...a, confirmUnsigned: async (k) => Array.from(k).join() === Array.from(vk).join() });
    expect(Array.from(opened)).toEqual(Array.from(vk));
  });

  it('a valid signature never asks confirmUnsigned', async () => {
    const granter = (await createAccountKeys()).keyset;
    const alice = (await createAccountKeys()).keyset;
    const share = await grantShare({ vaultKey: createVaultKey(), recipient: alice.publicKeys, recipientPersonKey: 'alice', granter, granterPersonKey: 'g', keyEpoch: 1, ...base });
    let asked = false;
    await openShare({ share, me: alice, myPersonKey: 'alice', granterSigningKey: granter.publicKeys.signing, ...base, expectedEpoch: 1, confirmUnsigned: async () => (asked = true) });
    expect(asked).toBe(false);
  });

  it('vaultKeyConfirmedByItems: the key must open an item at that epoch; no item there confirms nothing', async () => {
    const vk = createVaultKey();
    const other = createVaultKey();
    const it1 = { okey: 'i1', ...(await encryptItem(vk, payload('login'), { ...base, itemKey: 'i1', keyEpoch: 2 })) };
    const ctx = { ...base, keyEpoch: 2 };
    expect(await vaultKeyConfirmedByItems(vk, [it1], ctx)).toBe(true);
    expect(await vaultKeyConfirmedByItems(other, [it1], ctx)).toBe(false);
    expect(await vaultKeyConfirmedByItems(vk, [], ctx)).toBe(false);
    expect(await vaultKeyConfirmedByItems(vk, [it1], { ...base, keyEpoch: 3 })).toBe(false);
  });
});

describe('shares', () => {
  it('round trips for the recipient and rejects others', async () => {
    const granter = (await createAccountKeys()).keyset;
    const alice = (await createAccountKeys()).keyset;
    const bob = (await createAccountKeys()).keyset;
    const vk = createVaultKey();
    const share = await grantShare({ vaultKey: vk, recipient: alice.publicKeys, recipientPersonKey: 'alice', granter, granterPersonKey: 'g', keyEpoch: 1, ...base });
    expect(share.grantedBy).toBe('g');
    const opened = await openShare({ share, me: alice, myPersonKey: 'alice', granterSigningKey: granter.publicKeys.signing, ...base, expectedEpoch: 1 });
    expect(Array.from(opened)).toEqual(Array.from(vk));
    await expectKind(openShare({ share, me: bob, myPersonKey: 'alice', granterSigningKey: granter.publicKeys.signing, ...base, expectedEpoch: 1 }), 'decrypt');
    await expectKind(openShare({ share, me: alice, myPersonKey: 'alice', granterSigningKey: alice.publicKeys.signing, ...base, expectedEpoch: 1 }), 'verify');
  });

  it('rejects a share whose wrapped.ct was swapped', async () => {
    const granter = (await createAccountKeys()).keyset;
    const alice = (await createAccountKeys()).keyset;
    const mk = () => grantShare({ vaultKey: createVaultKey(), recipient: alice.publicKeys, recipientPersonKey: 'alice', granter, granterPersonKey: 'g', keyEpoch: 1, ...base });
    const [s1, s2] = await Promise.all([mk(), mk()]);
    s1.wrapped = { ...s1.wrapped, ct: s2.wrapped.ct };
    await expectKind(openShare({ share: s1, me: alice, myPersonKey: 'alice', granterSigningKey: granter.publicKeys.signing, ...base, expectedEpoch: 1 }), 'verify');
  });

  it('rejects a share replayed for another recipient or epoch', async () => {
    const granter = (await createAccountKeys()).keyset;
    const alice = (await createAccountKeys()).keyset;
    const share = await grantShare({ vaultKey: createVaultKey(), recipient: alice.publicKeys, recipientPersonKey: 'alice', granter, granterPersonKey: 'g', keyEpoch: 1, ...base });
    await expectKind(openShare({ share, me: alice, myPersonKey: 'mallory', granterSigningKey: granter.publicKeys.signing, ...base, expectedEpoch: 1 }), 'verify');
    await expectKind(openShare({ share: { ...share, keyEpoch: 2 }, me: alice, myPersonKey: 'alice', granterSigningKey: granter.publicKeys.signing, ...base, expectedEpoch: 2 }), 'verify');
  });

  it('refuses a validly signed share of another epoch than expected', async () => {
    const granter = (await createAccountKeys()).keyset;
    const alice = (await createAccountKeys()).keyset;
    const share = await grantShare({ vaultKey: createVaultKey(), recipient: alice.publicKeys, recipientPersonKey: 'alice', granter, granterPersonKey: 'g', keyEpoch: 1, ...base });
    await expectKind(openShare({ share, me: alice, myPersonKey: 'alice', granterSigningKey: granter.publicKeys.signing, ...base, expectedEpoch: 2 }), 'verify');
  });

  it('shareSigningBytes rejects pipes in its parts', () => {
    const ok = { tenantId: 't', vaultDocKey: 'v', recipientPersonKey: 'p', keyEpoch: 1, wrapped: { epk: { crv: 'P-256', x: 'x', y: 'y' }, iv: 'i', ct: 'c' } };
    expect(() => shareSigningBytes(ok)).not.toThrow();
    for (const k of ['tenantId', 'vaultDocKey', 'recipientPersonKey', 'backupKeyId'] as const) {
      expect(() => shareSigningBytes({ ...ok, [k]: 'a|b' })).toThrow(VaultCryptoError);
    }
  });

  it('recovery share opens with the backup private key', async () => {
    const granter = (await createAccountKeys()).keyset;
    const backup = await generateIdentityKeyPair();
    const vk = createVaultKey();
    const share = await grantRecoveryShare({
      vaultKey: vk,
      backupPublicKey: await crypto.subtle.exportKey('jwk', backup.publicKey),
      backupKeyId: 'bk1',
      granter,
      granterPersonKey: 'g',
      keyEpoch: 2,
      ...base,
    });
    expect(share.backupKeyId).toBe('bk1');
    const aad = vaultAad({ tenantId: T, vaultKey: V, slot: 'share:' + VAULT_RECOVERY_SHARE_ID, keyEpoch: 2 });
    expect(Array.from(await unwrapWith(backup.privateKey, share.wrapped, aad))).toEqual(Array.from(vk));
  });
});

describe('items', () => {
  const ctx = (itemKey = 'i1', keyEpoch = 1) => ({ ...base, itemKey, keyEpoch });

  it.each(Object.keys(ITEM_FIELDS) as VaultItemType[])('round trips %s', async (type) => {
    const vk = createVaultKey();
    const p = payload(type);
    const enc = await encryptItem(vk, p, ctx());
    expect(enc.keyEpoch).toBe(1);
    expect(await decryptItem(vk, enc, ctx())).toEqual(p);
  });

  it('fails when moved to another itemKey', async () => {
    const vk = createVaultKey();
    const enc = await encryptItem(vk, payload('note'), ctx('i1'));
    await expectKind(decryptItem(vk, enc, ctx('i2')), 'decrypt');
  });

  it('fails when an older-epoch item is read with the new key/epoch', async () => {
    const oldKey = createVaultKey();
    const enc = await encryptItem(oldKey, payload('login'), ctx('i1', 1));
    await expectKind(decryptItem(createVaultKey(), enc, ctx('i1', 2)), 'decrypt');
    await expectKind(decryptItem(oldKey, enc, ctx('i1', 2)), 'decrypt');
  });
});

describe('item payload validation', () => {
  const ctx = { ...base, itemKey: 'i1', keyEpoch: 1 };
  const sealRaw = async (vk: Uint8Array, v: unknown) => {
    const box = await seal(await importAesKey(vk), utf8(JSON.stringify(v)), vaultAad({ tenantId: T, vaultKey: V, slot: 'i1', keyEpoch: 1 }));
    return { ciphertext: box.ct, iv: box.iv };
  };
  it.each([
    ['null payload', null],
    ['unknown type', { ...payload('note'), type: 'bogus' }],
    ['non-array custom', { ...payload('note'), custom: 'x' }],
    ['non-string field', { ...payload('note'), fields: { text: 1 } }],
    ['bad file', { ...payload('document'), file: { fileId: 'f' } }],
  ])('rejects %s as format', async (_n, v) => {
    const vk = createVaultKey();
    await expectKind(decryptItem(vk, await sealRaw(vk, v), ctx), 'format');
  });
  it('accepts a valid file ref', async () => {
    const vk = createVaultKey();
    const p = { ...payload('document'), file: { fileId: 'f', name: 'n', mimeType: 'a/b', size: 1, dek: 'd' } };
    expect(await decryptItem(vk, await sealRaw(vk, p), ctx)).toEqual(p);
  });
});

describe('rotateItems', () => {
  it('re-encrypts under the new key and epoch only', async () => {
    const oldKey = createVaultKey();
    const newKey = createVaultKey();
    const items = await Promise.all(
      (['login', 'note'] as const).map(async (t, n) => ({
        ...new VaultItemModel(T),
        ...(await encryptItem(oldKey, payload(t), { ...base, itemKey: 'i' + n, keyEpoch: 1 })),
        okey: 'i' + n,
      })),
    );
    const out = await rotateItems({ oldKey, newKey, items, ...base, oldEpoch: 1, newEpoch: 2 });
    expect(out.map((o) => o.okey)).toEqual(['i0', 'i1']);
    for (const o of out) {
      expect(o.update.keyEpoch).toBe(2);
      const c = { ...base, itemKey: o.okey, keyEpoch: 2 };
      expect((await decryptItem(newKey, o.update, c)).notes).toBe('Käse');
      await expectKind(decryptItem(oldKey, o.update, c), 'decrypt');
    }
  });

  it('throws when an item cannot be decrypted', async () => {
    const oldKey = createVaultKey();
    const enc = await encryptItem(oldKey, payload('note'), { ...base, itemKey: 'i0', keyEpoch: 1 });
    const items = [{ ...new VaultItemModel(T), ...enc, okey: 'other' }];
    await expectKind(rotateItems({ oldKey, newKey: createVaultKey(), items, ...base, oldEpoch: 1, newEpoch: 2 }), 'decrypt');
  });
});

describe('ITEM_FIELDS', () => {
  it('marks exactly the sensitive fields concealed', () => {
    const concealed = Object.values(ITEM_FIELDS).flatMap((fs) => fs.filter((f) => f.concealed).map((f) => f.key));
    expect(concealed.sort()).toEqual(['ahv', 'cvc', 'number', 'passportNo', 'password', 'pin', 'secret', 'totp']);
  });
});

describe('F3 — previousKeys on a share', () => {
  it('grantShare and grantRecoveryShare copy previousKeys and the signature still verifies', async () => {
    const granter = (await createAccountKeys()).keyset;
    const alice = (await createAccountKeys()).keyset;
    const backupPublicKey = (await createAccountKeys()).keyset.publicKeys.identity;
    const chain = [{ keyEpoch: 1, box: { iv: 'aXY', ct: 'Y3Q' } }];
    const grant = { vaultKey: createVaultKey(), recipient: alice.publicKeys, recipientPersonKey: 'alice', granter, granterPersonKey: 'g', keyEpoch: 2, ...base };
    const open = { me: alice, myPersonKey: 'alice', granterSigningKey: granter.publicKeys.signing, ...base, expectedEpoch: 2 };
    const share = await grantShare({ ...grant, previousKeys: chain });
    expect(share.previousKeys).toEqual(chain);
    await expect(openShare({ ...open, share })).resolves.toBeTruthy();
    expect((await grantRecoveryShare({ ...grant, backupPublicKey, backupKeyId: 'b1', previousKeys: chain })).previousKeys).toEqual(chain);
    expect((await grantShare(grant)).previousKeys).toBeUndefined();
  });
});
