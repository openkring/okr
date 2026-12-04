import type { VaultItemModel } from '@okr/shared-models';
import { importAesKey, open, seal } from '../crypto/aead';
import { fromUtf8, utf8, vaultAad } from '../crypto/encoding';
import { VaultCryptoError } from '../crypto/errors';
import { ITEM_FIELDS, type VaultItemPayload } from './item-types';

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
const isStr = (v: unknown): v is string => typeof v === 'string';
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function isItemPayload(v: unknown): v is VaultItemPayload {
  if (!isObj(v)) return false;
  if (!isStr(v['title']) || !isStr(v['type']) || !Object.prototype.hasOwnProperty.call(ITEM_FIELDS, v['type'])) return false;
  if (typeof v['favorite'] !== 'boolean' || !isStr(v['notes'])) return false;
  if (!Array.isArray(v['tags']) || !v['tags'].every(isStr)) return false;
  if (!isObj(v['fields']) || !Object.values(v['fields']).every(isStr)) return false;
  if (
    !Array.isArray(v['custom']) ||
    !v['custom'].every((c) => isObj(c) && isStr(c['label']) && isStr(c['value']) && typeof c['concealed'] === 'boolean')
  )
    return false;
  const f = v['file'];
  if (f === undefined) return true;
  return isObj(f) && isStr(f['fileId']) && isStr(f['name']) && isStr(f['mimeType']) && typeof f['size'] === 'number' && isStr(f['dek']);
}

export async function decryptItem(vaultKey: Uint8Array, item: Pick<VaultItemModel, 'ciphertext' | 'iv'>, ctx: ItemContext): Promise<VaultItemPayload> {
  let parsed: unknown;
  const plain = await open(await importAesKey(vaultKey), { iv: item.iv, ct: item.ciphertext }, itemAad(ctx));
  try {
    parsed = JSON.parse(fromUtf8(plain));
  } catch {
    throw new VaultCryptoError('format', 'item payload is not valid JSON');
  }
  if (!isItemPayload(parsed)) throw new VaultCryptoError('format', 'item payload has an invalid shape');
  return parsed;
}

/**
 * Key confirmation (R28(a)): does `vaultKey` authenticate (AES-GCM) at least one of the vault's items at
 * `keyEpoch`? A vault with no item at that epoch has nothing to contradict the key: true. Used only when a
 * `_recovery` share's signature cannot be checked because its granter has replaced their account keys.
 */
export async function vaultKeyOpensAnItem(
  vaultKey: Uint8Array,
  items: (EncryptedItem & { okey: string })[],
  ctx: { tenantId: string; vaultDocKey: string; keyEpoch: number },
): Promise<boolean> {
  const atEpoch = items.filter((it) => it.keyEpoch === ctx.keyEpoch);
  if (atEpoch.length === 0) return true;
  const key = await importAesKey(vaultKey);
  for (const it of atEpoch) {
    try {
      await open(key, { iv: it.iv, ct: it.ciphertext }, itemAad({ ...ctx, itemKey: it.okey }));
      return true;
    } catch {
      // not this one: a single authenticated item is enough
    }
  }
  return false;
}
