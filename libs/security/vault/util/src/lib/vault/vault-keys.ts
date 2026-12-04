import type { VaultShareModel, WrappedKey } from '@okr/shared-models';
import { VAULT_RECOVERY_SHARE_ID } from '@okr/shared-models';
import { randomKey } from '../crypto/aead';
import { unwrapWith, wrapTo } from '../crypto/ecies';
import { utf8, vaultAad } from '../crypto/encoding';
import { VaultCryptoError } from '../crypto/errors';
import { signBytes, verifyBytes } from '../crypto/sign';
import type { PublicKeys, UnlockedKeyset } from '../keys/account-keys';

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

/** Verifies the granter's signature first (bad → 'verify'), then unwraps the vault key. */
export async function openShare(a: {
  share: VaultShareModel;
  me: UnlockedKeyset;
  myPersonKey: string;
  granterSigningKey: JsonWebKey;
  tenantId: string;
  vaultDocKey: string;
  /** the vault's current keyEpoch; a share of any other epoch is refused */
  expectedEpoch: number;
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
  if (!ok) throw new VaultCryptoError('verify', 'share signature invalid');
  return unwrapWith(a.me.identity.privateKey, share.wrapped, shareAad(a.tenantId, a.vaultDocKey, a.myPersonKey, share.keyEpoch));
}
