import type { VaultItemModel } from '@okr/shared-models';
import { decryptItem, encryptItem, type EncryptedItem } from './items';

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
