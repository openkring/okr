import { DEFAULT_DATE, DEFAULT_ICON, DEFAULT_INDEX, DEFAULT_KEY, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_TENANTS } from '@okr/shared-constants';
import type { FieldValue, Timestamp } from 'firebase/firestore';
import { OkrModel } from './base.model';

/**
 * End-to-end encrypted vault («Tresor», spec 1.196). The server only ever sees ciphertext and
 * public keys; no model here carries key material in the clear.
 */

// ---------- shared value types ----------

/** AES-256-GCM box: 96-bit IV and ciphertext (incl. tag), both base64. */
export interface SealedBox {
  iv: string;
  ct: string;
}

/** A key wrapped to a public key: ECDH P-256 ephemeral-static + HKDF-SHA-256, then AES-256-GCM. */
export interface WrappedKey {
  epk: JsonWebKey; // ephemeral public key
  iv: string;
  ct: string;
}

/** Argon2id parameters, stored with every password-derived wrap. */
export interface Argon2Params {
  m: number; // memory in KiB
  t: number; // iterations
  p: number; // parallelism
}

/** The account unlock key (AUK) wrapped for one unlock method. */
export interface AukWrap {
  method: 'password' | 'recovery' | 'passkey';
  credentialId?: string; // passkey only
  salt?: string; // password / recovery: base64 salt
  kdf?: Argon2Params; // password / recovery
  box: SealedBox;
}

/** A trustee's approval of a recovery request: their Shamir share re-encrypted to the requester. */
export interface RecoveryApproval {
  trusteePersonKey: string;
  wrapped: WrappedKey;
  signature: string;
  at: string; // StoreDateTime
  spokeInPerson?: boolean; // set by the approving client; checked by the rules and by onVaultRecoveryWritten
  shownFingerprint?: string; // set by the approving client; checked by the rules (length) and by onVaultRecoveryWritten (value)
  checkedAt?: string; // StoreDateTime, set by the function only
}

/** A member who left the vault: the key must be rotated (written by functions; members may only remove entries). */
export interface VaultLeaver {
  personKey: string;
  leftAt: string; // StoreDateTime
  keyEpoch: number;
}

/** The vault key of an earlier epoch, kept so older items stay readable. */
export interface VaultPreviousKey {
  keyEpoch: number;
  box: SealedBox;
}

export type VaultOwnerKind = 'person' | 'responsibility' | 'group' | 'role';
export type VaultRecoveryState = 'open' | 'done' | 'expired' | 'cancelled';

// ---------- vaults ----------

export class VaultModel implements OkrModel {
  public okey = DEFAULT_KEY;
  public tenants = DEFAULT_TENANTS;
  public isArchived = false;
  public index = DEFAULT_INDEX;
  public notes = DEFAULT_NOTES;

  public ownerKind: VaultOwnerKind = 'person';
  public ownerKey = ''; // personKey for 'person', responsibility okey for 'responsibility'
  public name = DEFAULT_NAME;
  public icon = DEFAULT_ICON;
  public color = '';
  public memberPersonKeys: string[] = []; // written by a Cloud Function only
  public keyEpoch = 1; // incremented on every key rotation
  public needsRotation = false;
  public leavers: VaultLeaver[] = []; // written by functions; members may only remove entries
  public hasRecoveryShare = false;
  public handoverFrom = ''; // personKey of the outgoing holder during a handover window
  public handoverUntil = DEFAULT_DATE; // StoreDate, end of the handover window
  public createdBy = ''; // personKey
  public createdAt = DEFAULT_DATE; // StoreDateTime
  public updatedAt = DEFAULT_DATE; // StoreDateTime

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const VaultCollection = 'vaults';
export const VaultModelName = 'vault';

/** vaults/{vaultKey}/shares/{personKey}: the vault key wrapped to one member. */
export class VaultShareModel {
  public wrapped: WrappedKey = { epk: {}, iv: '', ct: '' };
  public keyEpoch = 1;
  public grantedBy = ''; // personKey
  public signature = '';
  public backupKeyId?: string; // only on the recovery share
  public previousKeys?: VaultPreviousKey[];

  public tenants: string[] = DEFAULT_TENANTS;
  public isArchived = false;

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const VaultShareSubcollection = 'shares';
/** document id of the share wrapped to the tenant's backup key */
export const VAULT_RECOVERY_SHARE_ID = '_recovery';

/** vaults/{vaultKey}/items/{itemKey}: one encrypted entry. */
export class VaultItemModel {
  public ciphertext = '';
  public iv = '';
  public keyEpoch = 1;
  public createdAt = DEFAULT_DATE; // StoreDateTime
  public updatedAt = DEFAULT_DATE; // StoreDateTime
  public updatedBy = ''; // personKey

  public tenants: string[] = DEFAULT_TENANTS;
  public isArchived = false;

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const VaultItemSubcollection = 'items';

// ---------- per-person keys ----------

/** userKeys/{personKey}: public keys plus the encrypted private keyset. */
export class UserKeysModel implements OkrModel {
  public okey = DEFAULT_KEY; // = personKey
  public tenants = DEFAULT_TENANTS;
  public isArchived = false;

  public identityPublicKey: JsonWebKey = {}; // ECDH P-256
  public signingPublicKey: JsonWebKey = {}; // ECDSA P-256
  public keyset: SealedBox = { iv: '', ct: '' }; // private keys, sealed with the AUK
  public aukWraps: Record<string, AukWrap> = {}; // keyed 'password' | 'recovery' | 'passkey:{credentialId}'
  /**
   * A real Firestore server `Timestamp`, NOT a StoreDateTime string: the rule demands
   * `createdAt == request.time`, so the client writes `serverTimestamp()` (a `FieldValue`) and
   * reads back a `Timestamp`. `null` only on a model that was never written.
   */
  public createdAt: Timestamp | FieldValue | null = null;
  public keysReplacedAt = DEFAULT_DATE; // StoreDateTime, set by a Cloud Function only
  public autoLockMinutes?: number; // 1-60; absent = default 10 (reads must coalesce)

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const UserKeysCollection = 'userKeys';

// ---------- backup key and recovery ----------

/** vaultBackupKeys/{tenantId}: the tenant's recovery key, split among trustees (Shamir). */
export class VaultBackupKeyModel implements OkrModel {
  public okey = DEFAULT_KEY; // = tenantId
  public tenants = DEFAULT_TENANTS;
  public isArchived = false;

  public backupKeyId = '';
  public publicKey: JsonWebKey = {};
  public threshold = 2;
  public trusteePersonKeys: string[] = [];
  public dealerPersonKey = '';
  public dealerSignature = ''; // ECDSA P-256 by dealerPersonKey over backupKeySigningBytes, base64url
  public createdAt = DEFAULT_DATE; // StoreDateTime
  public updatedAt = DEFAULT_DATE; // StoreDateTime

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const VaultBackupKeyCollection = 'vaultBackupKeys';

/** vaultBackupKeys/{tenantId}/trusteeShares/{personKey} */
export class TrusteeShareModel {
  public wrapped: WrappedKey = { epk: {}, iv: '', ct: '' };
  public signature = '';
  public backupKeyId = '';

  public tenants: string[] = DEFAULT_TENANTS;
  public isArchived = false;

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const TrusteeShareSubcollection = 'trusteeShares';

/** vaultRecoveries/{requestKey}: a trustee-approved recovery of one person's access to one vault. */
export class VaultRecoveryModel implements OkrModel {
  public okey = DEFAULT_KEY;
  public tenants = DEFAULT_TENANTS;
  public isArchived = false;

  public vaultKey = '';
  public targetPersonKey = '';
  public requestedBy = ''; // personKey
  public approvals: RecoveryApproval[] = [];
  public state: VaultRecoveryState = 'open';
  public expiresAt = DEFAULT_DATE; // StoreDateTime, 7 days after creation
  public createdAt = DEFAULT_DATE; // StoreDateTime

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const VaultRecoveryCollection = 'vaultRecoveries';

// ---------- trustee change ----------

export type VaultTrusteeChangeState = VaultRecoveryState;

/** vaultTrusteeChanges/{key}: a trustee-approved change of the trustee set (new backup key). */
export class VaultTrusteeChangeModel implements OkrModel {
  public okey = DEFAULT_KEY;
  public tenants = DEFAULT_TENANTS;
  public isArchived = false;

  public proposedBy = ''; // personKey
  public oldBackupKeyId = '';
  public newTrusteePersonKeys: string[] = [];
  public newThreshold = 2;
  public approvals: RecoveryApproval[] = [];
  public state: VaultTrusteeChangeState = 'open';
  public expiresAt = DEFAULT_DATE; // StoreDateTime
  public createdAt = DEFAULT_DATE; // StoreDateTime
  public completedAt = DEFAULT_DATE; // StoreDateTime
  public newBackupKeyId = '';

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const VaultTrusteeChangeCollection = 'vaultTrusteeChanges';
export const VaultTrusteeChangeModelName = 'vaultTrusteeChange';
