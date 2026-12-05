import type { VaultItemModel } from '@okr/shared-models';
import { importAesKey } from '../crypto/aead';
import { decryptItem, encryptItem, type EncryptedItem } from './items';

/** §15.6: re-encryption runs in batches of at most this many items. */
export const VAULT_REENCRYPT_BATCH = 400;

/**
 * The keys of the items still below `currentEpoch`, most recently updated first, at most `limit`.
 * The order compares `updatedAt` as plain strings: it relies on fixed-width StoreDateTime values (`yyyyMMddHHmmss`),
 * where the string order is the time order.
 */
export function reencryptPlan(items: { okey: string; keyEpoch: number; updatedAt: string }[], currentEpoch: number, limit = VAULT_REENCRYPT_BATCH): string[] {
  return items
    .filter((it) => it.keyEpoch < currentEpoch)
    .sort((x, y) => (x.updatedAt < y.updatedAt ? 1 : x.updatedAt > y.updatedAt ? -1 : 0))
    .slice(0, Math.max(0, limit))
    .map((it) => it.okey);
}

/**
 * §15.6 resumable re-encryption: each item is decrypted with the key of its own epoch (from `keys`, the opened
 * chain plus whatever the caller adds) and encrypted under the new key and epoch. An item whose epoch key is
 * missing or that fails to decrypt lands in `failed`; the call itself never rejects for one item. A broken
 * `newKey` is checked once up front and rejects the whole call ('format'), instead of marking every item failed.
 * `readCiphertext` is the ciphertext as read, for the caller's write precondition.
 */
export async function reencryptItems(a: {
  keys: Map<number, Uint8Array>;
  newKey: Uint8Array;
  newEpoch: number;
  items: (VaultItemModel & { okey: string })[];
  tenantId: string;
  vaultDocKey: string;
}): Promise<{ updates: { okey: string; readCiphertext: string; update: EncryptedItem }[]; failed: string[] }> {
  await importAesKey(a.newKey); // throws 'format' unless 32 bytes
  const updates: { okey: string; readCiphertext: string; update: EncryptedItem }[] = [];
  const failed: string[] = [];
  for (const it of a.items) {
    const key = a.keys.get(it.keyEpoch);
    if (!key) {
      failed.push(it.okey);
      continue;
    }
    try {
      const payload = await decryptItem(key, it, { tenantId: a.tenantId, vaultDocKey: a.vaultDocKey, itemKey: it.okey, keyEpoch: it.keyEpoch });
      const update = await encryptItem(a.newKey, payload, { tenantId: a.tenantId, vaultDocKey: a.vaultDocKey, itemKey: it.okey, keyEpoch: a.newEpoch });
      updates.push({ okey: it.okey, readCiphertext: it.ciphertext, update });
    } catch {
      failed.push(it.okey);
    }
  }
  return { updates, failed };
}
