import type { VaultItemModel } from '@okr/shared-models';
import { decryptItem, encryptItem, type EncryptedItem } from './items';

/** §15.6: re-encryption runs in batches of at most this many items. */
export const VAULT_REENCRYPT_BATCH = 400;

/** The keys of the items still below `currentEpoch`, most recently updated first, at most `limit`. */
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
 * missing or that fails to decrypt lands in `failed`; the call itself never rejects for one item.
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

/**
 * Re-encrypts every item under the new key and epoch. A failing item rejects the whole call
 * (never silently dropped); the caller decides what to do.
 */
export async function rotateItems(a: {
  oldKey: Uint8Array;
  newKey: Uint8Array;
  items: (VaultItemModel & { okey: string })[];
  tenantId: string;
  vaultDocKey: string;
  oldEpoch: number;
  newEpoch: number;
}): Promise<{ okey: string; update: EncryptedItem }[]> {
  return Promise.all(
    a.items.map(async (it) => {
      const payload = await decryptItem(a.oldKey, it, { tenantId: a.tenantId, vaultDocKey: a.vaultDocKey, itemKey: it.okey, keyEpoch: a.oldEpoch });
      const update = await encryptItem(a.newKey, payload, { tenantId: a.tenantId, vaultDocKey: a.vaultDocKey, itemKey: it.okey, keyEpoch: a.newEpoch });
      return { okey: it.okey, update };
    }),
  );
}
