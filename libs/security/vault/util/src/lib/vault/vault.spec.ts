import { describe, expect, it } from 'vitest';
import { VaultItemModel, VAULT_RECOVERY_SHARE_ID } from '@okr/shared-models';
import { generateIdentityKeyPair, unwrapWith } from '../crypto/ecies';
import { importAesKey, seal } from '../crypto/aead';
import { fromB64, toB64, utf8, vaultAad } from '../crypto/encoding';
import { VaultCryptoError } from '../crypto/errors';
import { createAccountKeys } from '../keys/account-keys';
import { ITEM_FIELDS, type VaultItemPayload, type VaultItemType } from './item-types';
import { decryptItem, encryptItem } from './items';
import { reencryptItems, reencryptPlan, rotateItems, VAULT_REENCRYPT_BATCH } from './rotation';
import {
  createVaultKey,
  grantRecoveryShare,
  grantShare,
  openPreviousKeys,
  openShare,
  sealPreviousKeys,
  shareSigningBytes,
  VAULT_MAX_PREVIOUS_KEYS,
  vaultKeyConfirmedByItems,
} from './vault-keys';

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

describe('§15.6 — previous-key chain and resumable re-encryption', () => {
  const ctx = base;
  const k1 = createVaultKey();
  const k2 = createVaultKey();
  const k3 = createVaultKey();
  const flip = (b64: string) => {
    const b = fromB64(b64);
    b[0] ^= 1;
    return toB64(b);
  };
  const item = async (key: Uint8Array, okey: string, keyEpoch: number) => ({
    ...new VaultItemModel(T),
    ...(await encryptItem(key, payload('note'), { ...base, itemKey: okey, keyEpoch })),
    okey,
  });

  it('limits are the spec values', () => {
    expect(VAULT_MAX_PREVIOUS_KEYS).toBe(20);
    expect(VAULT_REENCRYPT_BATCH).toBe(400);
  });

  it('sealPreviousKeys → openPreviousKeys round trip over two rotations', async () => {
    const c2 = await sealPreviousKeys({ newKey: k2, newEpoch: 2, oldKey: k1, oldEpoch: 1, oldChain: new Map(), ...ctx });
    const c3 = await sealPreviousKeys({ newKey: k3, newEpoch: 3, oldKey: k2, oldEpoch: 2, oldChain: await openPreviousKeys({ vaultKey: k2, keyEpoch: 2, chain: c2, ...ctx }), ...ctx });
    expect(c3.map((e) => e.keyEpoch)).toEqual([2, 1]);
    const m = await openPreviousKeys({ vaultKey: k3, keyEpoch: 3, chain: c3, ...ctx });
    expect([...m.keys()]).toEqual([2, 1]);
    expect(m.get(1)).toEqual(k1);
    expect(m.get(2)).toEqual(k2);
  });

  it('an absent chain opens to an empty map', async () => {
    expect((await openPreviousKeys({ vaultKey: k2, keyEpoch: 2, chain: undefined, ...ctx })).size).toBe(0);
  });

  it('a chain entry moved to another vault or epoch, or tampered with, is skipped', async () => {
    const c2 = await sealPreviousKeys({ newKey: k2, newEpoch: 2, oldKey: k1, oldEpoch: 1, oldChain: new Map(), ...ctx });
    expect((await openPreviousKeys({ vaultKey: k2, keyEpoch: 2, chain: c2, ...ctx, vaultDocKey: 'other' })).size).toBe(0);
    expect((await openPreviousKeys({ vaultKey: k2, keyEpoch: 3, chain: c2, ...ctx })).size).toBe(0);
    expect((await openPreviousKeys({ vaultKey: k2, keyEpoch: 2, chain: [{ ...c2[0], keyEpoch: 0 }], ...ctx })).size).toBe(0);
    expect((await openPreviousKeys({ vaultKey: k2, keyEpoch: 2, chain: [{ ...c2[0], box: { ...c2[0].box, ct: flip(c2[0].box.ct) } }], ...ctx })).size).toBe(0);
  });

  it('an entry at or above the current epoch is skipped', async () => {
    const c2 = await sealPreviousKeys({ newKey: k2, newEpoch: 2, oldKey: k1, oldEpoch: 1, oldChain: new Map(), ...ctx });
    expect((await openPreviousKeys({ vaultKey: k2, keyEpoch: 2, chain: [{ ...c2[0], keyEpoch: 2 }], ...ctx })).size).toBe(0);
  });

  it('more than 20 previous keys is refused', async () => {
    const oldChain = new Map(Array.from({ length: 20 }, (_, i) => [i + 1, createVaultKey()] as [number, Uint8Array]));
    await expectKind(sealPreviousKeys({ newKey: k3, newEpoch: 22, oldKey: k2, oldEpoch: 21, oldChain, ...ctx }), 'format');
  });

  it('exactly 20 previous keys is accepted', async () => {
    const oldChain = new Map(Array.from({ length: 19 }, (_, i) => [i + 1, createVaultKey()] as [number, Uint8Array]));
    expect(await sealPreviousKeys({ newKey: k3, newEpoch: 21, oldKey: k2, oldEpoch: 20, oldChain, ...ctx })).toHaveLength(20);
  });

  it('reencryptPlan: older epochs only, newest first, capped', () => {
    expect(reencryptPlan([{ okey: 'a', keyEpoch: 1, updatedAt: '1' }, { okey: 'b', keyEpoch: 2, updatedAt: '3' }, { okey: 'c', keyEpoch: 1, updatedAt: '2' }], 2, 1)).toEqual(['c']);
    expect(reencryptPlan([{ okey: 'a', keyEpoch: 1, updatedAt: '1' }, { okey: 'b', keyEpoch: 2, updatedAt: '3' }, { okey: 'c', keyEpoch: 1, updatedAt: '2' }], 2)).toEqual(['c', 'a']);
  });

  it('reencryptPlan caps at 400 by default', () => {
    const items = Array.from({ length: 450 }, (_, i) => ({ okey: 'i' + i, keyEpoch: 1, updatedAt: String(i).padStart(4, '0') }));
    const plan = reencryptPlan(items, 2);
    expect(plan).toHaveLength(400);
    expect(plan[0]).toBe('i449');
  });

  it('reencryptItems re-encrypts items of two old epochs and reports a broken one', async () => {
    const i1 = await item(k1, 'i1', 1);
    const i2 = await item(k2, 'i2', 2);
    const broken = { ...(await item(k1, 'x', 1)), okey: 'broken' };
    const r = await reencryptItems({ keys: new Map([[1, k1], [2, k2]]), newKey: k3, newEpoch: 3, items: [i1, i2, broken], ...ctx });
    expect(r.updates.map((u) => u.update.keyEpoch)).toEqual([3, 3]);
    expect(r.updates.map((u) => u.okey)).toEqual(['i1', 'i2']);
    expect(r.updates[0].readCiphertext).toBe(i1.ciphertext);
    expect(r.failed).toEqual([broken.okey]);
    expect((await decryptItem(k3, r.updates[1].update, { ...base, itemKey: 'i2', keyEpoch: 3 })).notes).toBe('Käse');
  });

  it('reencryptItems reports an item whose epoch key is missing', async () => {
    const i1 = await item(k1, 'i1', 1);
    const r = await reencryptItems({ keys: new Map(), newKey: k3, newEpoch: 3, items: [i1], ...ctx });
    expect(r).toEqual({ updates: [], failed: ['i1'] });
  });

  it('a sealed chain survives grantShare and opens with the share key', async () => {
    const granter = (await createAccountKeys()).keyset;
    const alice = (await createAccountKeys()).keyset;
    const grant = { recipient: alice.publicKeys, recipientPersonKey: 'alice', granter, granterPersonKey: 'g', ...base };
    const open = { me: alice, myPersonKey: 'alice', granterSigningKey: granter.publicKeys.signing, ...base, expectedEpoch: 2 };
    const chain = await sealPreviousKeys({ newKey: k2, newEpoch: 2, oldKey: k1, oldEpoch: 1, oldChain: new Map(), ...ctx });
    const share = await grantShare({ ...grant, vaultKey: k2, keyEpoch: 2, previousKeys: chain });
    const opened = await openShare({ ...open, share });
    expect((await openPreviousKeys({ vaultKey: opened, keyEpoch: 2, chain: share.previousKeys, ...ctx })).get(1)).toEqual(k1);
  });
});
