import type { VaultPreviousKey, VaultShareModel, WrappedKey } from '@okr/shared-models';
import { VAULT_RECOVERY_SHARE_ID } from '@okr/shared-models';
import { importAesKey, open, randomKey, seal } from '../crypto/aead';
import { unwrapWith, wrapTo } from '../crypto/ecies';
import { utf8, vaultAad } from '../crypto/encoding';
import { VaultCryptoError } from '../crypto/errors';
import { signBytes, verifyBytes } from '../crypto/sign';
import type { PublicKeys, UnlockedKeyset } from '../keys/account-keys';
import { vaultKeyOpensAnItem, type EncryptedItem } from './items';

/** A fresh 32-byte vault key. */
export function createVaultKey(): Uint8Array {
  return randomKey();
}

export interface ShareSigningInput {
  tenantId: string;
  vaultDocKey: string;
  recipientPersonKey: string;
  keyEpoch: number;
  wrapped: WrappedKey;
  backupKeyId?: string;
}

/**
 * Canonical bytes a share signature covers (never JSON.stringify):
 * `vault:v1:share|tenant|vault|recipient|epoch|epk.crv|epk.x|epk.y|iv|ct|backupKeyId-or-empty`.
 */
export function shareSigningBytes(a: ShareSigningInput): Uint8Array {
  for (const part of [a.tenantId, a.vaultDocKey, a.recipientPersonKey, a.backupKeyId ?? '']) {
    if (part.includes('|')) throw new VaultCryptoError('format', 'share signing parts must not contain "|"');
  }
  const { epk, iv, ct } = a.wrapped;
  return utf8(
    ['vault:v1:share', a.tenantId, a.vaultDocKey, a.recipientPersonKey, a.keyEpoch, epk.crv, epk.x, epk.y, iv, ct, a.backupKeyId ?? ''].join('|'),
  );
}

const shareAad = (tenantId: string, vaultDocKey: string, recipientPersonKey: string, keyEpoch: number) =>
  vaultAad({ tenantId, vaultKey: vaultDocKey, slot: 'share:' + recipientPersonKey, keyEpoch });

interface GrantCommon {
  vaultKey: Uint8Array;
  granter: UnlockedKeyset;
  granterPersonKey: string;
  tenantId: string;
  vaultDocKey: string;
  keyEpoch: number;
  /**
   * F3: the vault keys of earlier epochs, sealed under this vault key; copied onto the share verbatim. Not part of
   * `shareSigningBytes`: the chain is authenticated by AES-GCM under the vault key itself.
   */
  previousKeys?: VaultPreviousKey[];
}

async function buildShare(a: GrantCommon, recipientPub: JsonWebKey, recipientPersonKey: string, backupKeyId?: string): Promise<VaultShareModel> {
  const wrapped = await wrapTo(recipientPub, a.vaultKey, shareAad(a.tenantId, a.vaultDocKey, recipientPersonKey, a.keyEpoch));
  const signature = await signBytes(
    a.granter.signing.privateKey,
    shareSigningBytes({ tenantId: a.tenantId, vaultDocKey: a.vaultDocKey, recipientPersonKey, keyEpoch: a.keyEpoch, wrapped, backupKeyId }),
  );
  return {
    wrapped,
    keyEpoch: a.keyEpoch,
    grantedBy: a.granterPersonKey,
    signature,
    ...(backupKeyId ? { backupKeyId } : {}),
    ...(a.previousKeys ? { previousKeys: a.previousKeys } : {}),
    tenants: [a.tenantId],
    isArchived: false,
  };
}

export function grantShare(a: GrantCommon & { recipient: PublicKeys; recipientPersonKey: string }): Promise<VaultShareModel> {
  return buildShare(a, a.recipient.identity, a.recipientPersonKey);
}

/** The recovery share is wrapped to the tenant backup key; its recipient key is `_recovery`. */
export function grantRecoveryShare(a: GrantCommon & { backupPublicKey: JsonWebKey; backupKeyId: string }): Promise<VaultShareModel> {
  return buildShare(a, a.backupPublicKey, VAULT_RECOVERY_SHARE_ID, a.backupKeyId);
}

/**
 * Verifies the granter's signature first (bad → 'verify'), then unwraps the vault key. With `confirmUnsigned`
 * (I1, R28(a) applied to member shares: the granter replaced their keys after granting), a share whose
 * signature fails is unwrapped anyway and accepted only if the callback confirms the key — else 'verify'.
 */
export async function openShare(a: {
  share: VaultShareModel;
  me: UnlockedKeyset;
  myPersonKey: string;
  granterSigningKey: JsonWebKey;
  tenantId: string;
  vaultDocKey: string;
  /** the vault's current keyEpoch; a share of any other epoch is refused */
  expectedEpoch: number;
  /** only for a granter with replaced keys: confirms an unsigned key (e.g. it authenticates an item) */
  confirmUnsigned?: (vaultKey: Uint8Array) => Promise<boolean>;
}): Promise<Uint8Array> {
  const { share } = a;
  if (share.keyEpoch !== a.expectedEpoch) throw new VaultCryptoError('verify', 'share epoch mismatch');
  const ok = await verifyBytes(
    a.granterSigningKey,
    shareSigningBytes({
      tenantId: a.tenantId,
      vaultDocKey: a.vaultDocKey,
      recipientPersonKey: a.myPersonKey,
      keyEpoch: share.keyEpoch,
      wrapped: share.wrapped,
      backupKeyId: share.backupKeyId,
    }),
    share.signature,
  );
  if (!ok && !a.confirmUnsigned) throw new VaultCryptoError('verify', 'share signature invalid');
  const vaultKey = await unwrapWith(a.me.identity.privateKey, share.wrapped, shareAad(a.tenantId, a.vaultDocKey, a.myPersonKey, share.keyEpoch));
  if (!ok && !(await a.confirmUnsigned?.(vaultKey))) {
    vaultKey.fill(0);
    throw new VaultCryptoError('verify', 'unsigned share not confirmed by the vault items');
  }
  return vaultKey;
}

/**
 * I1: the strict item confirmation for a member share from a granter with replaced keys — the key must
 * authenticate (AES-GCM) at least one item at `keyEpoch`. Unlike `vaultKeyOpensAnItem`, a vault without items at
 * that epoch confirms nothing (the writers of member shares are a wider set than those of `_recovery`).
 */
export async function vaultKeyConfirmedByItems(
  vaultKey: Uint8Array,
  items: (EncryptedItem & { okey: string })[],
  ctx: { tenantId: string; vaultDocKey: string; keyEpoch: number },
): Promise<boolean> {
  if (!items.some((it) => it.keyEpoch === ctx.keyEpoch)) return false;
  return vaultKeyOpensAnItem(vaultKey, items, ctx);
}

/** §15.6: at most this many earlier vault keys travel on a share (`previousKeys`). */
export const VAULT_MAX_PREVIOUS_KEYS = 20;

const previousKeyAad = (tenantId: string, vaultDocKey: string, epoch: number, keyEpoch: number) =>
  vaultAad({ tenantId, vaultKey: vaultDocKey, slot: 'prev:' + epoch, keyEpoch });

/**
 * §15.6 rotation: seals the old vault key and every key of the old chain under the new vault key (AES-GCM, AAD
 * binds tenant, vault, the sealed epoch and the new epoch), newest epoch first. The chain goes onto every share of
 * the new epoch (`previousKeys`). More than `VAULT_MAX_PREVIOUS_KEYS` entries, an epoch not below the new one, or a
 * sealed key that is not 32 bytes is refused with 'format'.
 */
export async function sealPreviousKeys(a: {
  newKey: Uint8Array;
  newEpoch: number;
  oldKey: Uint8Array;
  oldEpoch: number;
  oldChain: Map<number, Uint8Array>;
  tenantId: string;
  vaultDocKey: string;
}): Promise<VaultPreviousKey[]> {
  const keys = new Map(a.oldChain);
  keys.set(a.oldEpoch, a.oldKey);
  if (keys.size > VAULT_MAX_PREVIOUS_KEYS) throw new VaultCryptoError('format', 'too many previous vault keys');
  if ([...keys.values()].some((k) => k.length !== 32)) throw new VaultCryptoError('format', 'a previous vault key must be 32 bytes');
  const epochs = [...keys.keys()].sort((x, y) => y - x);
  if (epochs.some((e) => !Number.isInteger(e) || e >= a.newEpoch)) throw new VaultCryptoError('format', 'previous epoch not below the new one');
  const key = await importAesKey(a.newKey);
  const chain: VaultPreviousKey[] = [];
  for (const epoch of epochs) {
    const box = await seal(key, keys.get(epoch) as Uint8Array, previousKeyAad(a.tenantId, a.vaultDocKey, epoch, a.newEpoch));
    chain.push({ keyEpoch: epoch, box });
  }
  return chain;
}

/**
 * Opens a share's `previousKeys` chain with the current vault key. An entry at or above the current epoch, or one
 * that fails to open (moved, tampered with), is skipped: the items of that epoch then show as damaged.
 */
export async function openPreviousKeys(a: {
  vaultKey: Uint8Array;
  keyEpoch: number;
  chain: VaultPreviousKey[] | undefined;
  tenantId: string;
  vaultDocKey: string;
}): Promise<Map<number, Uint8Array>> {
  const out = new Map<number, Uint8Array>();
  if (!a.chain?.length) return out;
  const key = await importAesKey(a.vaultKey);
  for (const entry of a.chain) {
    if (entry.keyEpoch >= a.keyEpoch || out.has(entry.keyEpoch)) continue;
    try {
      const raw = await open(key, entry.box, previousKeyAad(a.tenantId, a.vaultDocKey, entry.keyEpoch, a.keyEpoch));
      if (raw.length === 32) out.set(entry.keyEpoch, raw);
    } catch {
      // skipped: the items of this epoch show as damaged
    }
  }
  return out;
}
