import type { VaultItemModel } from '@okr/shared-models';
import { importAesKey, open, seal } from '../crypto/aead';
import { fromUtf8, utf8, vaultAad } from '../crypto/encoding';
import { VaultCryptoError } from '../crypto/errors';
import type { VaultItemPayload } from './item-types';

export interface ItemContext {
  tenantId: string;
  vaultDocKey: string;
  itemKey: string;
  keyEpoch: number;
}

export type EncryptedItem = Pick<VaultItemModel, 'ciphertext' | 'iv' | 'keyEpoch'>;

const itemAad = (c: ItemContext) => vaultAad({ tenantId: c.tenantId, vaultKey: c.vaultDocKey, slot: c.itemKey, keyEpoch: c.keyEpoch });

export async function encryptItem(vaultKey: Uint8Array, p: VaultItemPayload, ctx: ItemContext): Promise<EncryptedItem> {
  const box = await seal(await importAesKey(vaultKey), utf8(JSON.stringify(p)), itemAad(ctx));
  return { ciphertext: box.ct, iv: box.iv, keyEpoch: ctx.keyEpoch };
}

/** The AAD binds tenant, vault, item and epoch: a moved or stale item fails with 'decrypt'. */
export async function decryptItem(vaultKey: Uint8Array, item: Pick<VaultItemModel, 'ciphertext' | 'iv'>, ctx: ItemContext): Promise<VaultItemPayload> {
  const plain = await open(await importAesKey(vaultKey), { iv: item.iv, ct: item.ciphertext }, itemAad(ctx));
  try {
    return JSON.parse(fromUtf8(plain)) as VaultItemPayload;
  } catch {
    throw new VaultCryptoError('format', 'item payload is not valid JSON');
  }
}
