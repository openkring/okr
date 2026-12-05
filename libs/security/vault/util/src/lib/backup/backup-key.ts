import type { RecoveryApproval, TrusteeShareModel, UserKeysModel, VaultBackupKeyModel, VaultShareModel, WrappedKey } from '@okr/shared-models';
import { VAULT_RECOVERY_SHARE_ID } from '@okr/shared-models';
import { unwrapWith, wrapTo } from '../crypto/ecies';
import { fromB64, toB64, utf8, vaultAad } from '../crypto/encoding';
import { VaultCryptoError, VaultRecoveryShareError } from '../crypto/errors';
import { signBytes, verifyBytes } from '../crypto/sign';
import type { PublicKeys, UnlockedKeyset } from '../keys/account-keys';
import { grantRecoveryShare, shareSigningBytes } from '../vault/vault-keys';

const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;

export interface BackupTrustee {
  personKey: string;
  publicKeys: PublicKeys;
}

export interface BackupKeyMaterial {
  backupKeyId: string;
  publicKey: JsonWebKey;
  trusteeShares: Record<string, TrusteeShareModel>;
  /** the dealer's signature over `backupKeySigningBytes` of the new backup key document (§15) */
  dealerSignature: string;
}

/**
 * What a trustee approval is for (§15): a recovery or a trustee change. The purpose is bound into both the AAD and
 * the signature, so an approval given for one never opens as the other, even under the same request key.
 */
export type ApprovalPurpose = 'recovery' | 'trusteeChange';

/** A `_recovery` share to move to a new backup key. */
export interface RecoveryShareInput {
  vaultDocKey: string;
  share: VaultShareModel;
  expectedEpoch: number;
  /** the granter's signing key from `userKeys`; absent when it cannot be read (then only `granterKeysReplaced` lets it pass) */
  granterSigningKey?: JsonWebKey;
  /**
   * R28(a): the granter replaced their account keys after granting, or their keys can no longer be read (erased, or
   * detached on tenant exit), so the signature cannot be checked any more. The share is re-wrapped anyway; its unwrap
   * is still AEAD-bound to tenant, vault, slot and epoch.
   */
  granterKeysReplaced?: boolean;
}

function noPipe(...parts: string[]): void {
  for (const p of parts) if (p.includes('|')) throw new VaultCryptoError('format', 'signing parts must not contain "|"');
}

const trusteeAad = (tenantId: string, backupKeyId: string, trusteePersonKey: string) =>
  vaultAad({ tenantId, vaultKey: 'backup:' + backupKeyId, slot: 'trustee:' + trusteePersonKey, keyEpoch: 0 });

const approvalAad = (tenantId: string, requestKey: string, trusteePersonKey: string, purpose: ApprovalPurpose) =>
  vaultAad({
    tenantId, vaultKey: (purpose === 'trusteeChange' ? 'change:' : 'recovery:') + requestKey, slot: 'approval:' + trusteePersonKey, keyEpoch: 0,
  });

function trusteeSigningBytes(tenantId: string, backupKeyId: string, trusteePersonKey: string, w: WrappedKey): Uint8Array {
  noPipe(tenantId, backupKeyId, trusteePersonKey);
  return utf8(['vault:v1:trustee', tenantId, backupKeyId, trusteePersonKey, w.epk.crv, w.epk.x, w.epk.y, w.iv, w.ct].join('|'));
}

function approvalSigningBytes(tenantId: string, requestKey: string, trusteePersonKey: string, w: WrappedKey, purpose: ApprovalPurpose): Uint8Array {
  noPipe(tenantId, requestKey, trusteePersonKey);
  return utf8([purpose === 'trusteeChange' ? 'vault:v1:changeapproval' : 'vault:v1:approval', tenantId, requestKey, trusteePersonKey, w.epk.crv, w.epk.x, w.epk.y, w.iv, w.ct].join('|'));
}

/**
 * Creates a fresh backup ECDH key, splits its private scalar with Shamir (threshold of n) and wraps one
 * share to each trustee, signed by the dealer. The whole private key is never returned or stored.
 */
export async function createBackupKey(a: {
  trustees: BackupTrustee[];
  threshold: number;
  dealer: UnlockedKeyset;
  dealerPersonKey: string;
  tenantId: string;
}): Promise<BackupKeyMaterial> {
  const n = a.trustees.length;
  if (!Number.isInteger(a.threshold) || a.threshold < 2 || a.threshold > n) {
    throw new VaultCryptoError('format', 'threshold must be between 2 and the number of trustees');
  }
  if (new Set(a.trustees.map((t) => t.personKey)).size !== n) throw new VaultCryptoError('format', 'duplicate trustee');

  const pair = await crypto.subtle.generateKey(ECDH, true, ['deriveBits']);
  const priv = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const pub = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const publicKey: JsonWebKey = { kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y };
  const d = fromB64(priv.d as string);
  const backupKeyId = toB64(crypto.getRandomValues(new Uint8Array(16)));

  let parts: Uint8Array[] = [];
  try {
    const { split } = await import('shamir-secret-sharing');
    parts = await split(d, n, a.threshold);
    const trusteeShares: Record<string, TrusteeShareModel> = {};
    for (let i = 0; i < n; i++) {
      const t = a.trustees[i];
      const wrapped = await wrapTo(t.publicKeys.identity, parts[i], trusteeAad(a.tenantId, backupKeyId, t.personKey));
      const signature = await signBytes(a.dealer.signing.privateKey, trusteeSigningBytes(a.tenantId, backupKeyId, t.personKey, wrapped));
      trusteeShares[t.personKey] = { wrapped, signature, backupKeyId, tenants: [a.tenantId], isArchived: false } as TrusteeShareModel;
    }
    const dealerSignature = await signBackupKeyDoc(a.dealer, {
      tenantId: a.tenantId, backupKeyId, publicKey, threshold: a.threshold,
      trusteePersonKeys: a.trustees.map((t) => t.personKey), dealerPersonKey: a.dealerPersonKey,
    });
    return { backupKeyId, publicKey, trusteeShares, dealerSignature };
  } finally {
    d.fill(0);
    for (const p of parts) p.fill(0);
  }
}

/**
 * A trustee verifies the dealer's signature, unwraps their share and re-wraps it to the requester's
 * identity key, signed with the trustee's signing key.
 */
export async function releaseShareTo(a: {
  myShare: TrusteeShareModel;
  me: UnlockedKeyset;
  myPersonKey: string;
  requester: PublicKeys;
  /** absent when the dealer's keys cannot be read (erased, or detached on tenant exit): then `dealerKeysReplaced` must be set */
  dealerSigningKey: JsonWebKey | undefined;
  tenantId: string;
  requestKey: string;
  /**
   * R28(b): the dealer replaced their account keys after dealing, or their keys cannot be read any more, so their
   * signature cannot be checked. The part is released anyway: the requester's combineBackupKey only accepts parts
   * that rebuild the stored backup public key.
   */
  dealerKeysReplaced?: boolean;
  /** default 'recovery'; for 'trusteeChange' `requestKey` is the change key */
  purpose?: ApprovalPurpose;
  /** §15.5: not signed, checked by the trigger */
  spokeInPerson?: boolean;
  shownFingerprint?: string;
}): Promise<RecoveryApproval> {
  const purpose = a.purpose ?? 'recovery';
  const { myShare } = a;
  const ok = !!a.dealerSigningKey && await verifyBytes(
    a.dealerSigningKey,
    trusteeSigningBytes(a.tenantId, myShare.backupKeyId, a.myPersonKey, myShare.wrapped),
    myShare.signature,
  );
  if (!ok && !a.dealerKeysReplaced) throw new VaultCryptoError('verify', 'trustee share signature invalid');
  const raw = await unwrapWith(a.me.identity.privateKey, myShare.wrapped, trusteeAad(a.tenantId, myShare.backupKeyId, a.myPersonKey));
  try {
    const wrapped = await wrapTo(a.requester.identity, raw, approvalAad(a.tenantId, a.requestKey, a.myPersonKey, purpose));
    const signature = await signBytes(a.me.signing.privateKey, approvalSigningBytes(a.tenantId, a.requestKey, a.myPersonKey, wrapped, purpose));
    return {
      trusteePersonKey: a.myPersonKey, wrapped, signature, at: new Date().toISOString(),
      ...(a.spokeInPerson !== undefined ? { spokeInPerson: a.spokeInPerson } : {}),
      ...(a.shownFingerprint !== undefined ? { shownFingerprint: a.shownFingerprint } : {}),
    };
  } finally {
    raw.fill(0);
  }
}

/** The requester verifies the trustee's signature, then unwraps the raw Shamir share. */
export async function openRecoveryApproval(a: {
  approval: RecoveryApproval;
  me: UnlockedKeyset;
  requestKey: string;
  tenantId: string;
  trusteeSigningKey: JsonWebKey;
  /** default 'recovery'; must match the purpose the approval was released for */
  purpose?: ApprovalPurpose;
}): Promise<Uint8Array> {
  const { approval } = a;
  const purpose = a.purpose ?? 'recovery';
  const ok = await verifyBytes(
    a.trusteeSigningKey,
    approvalSigningBytes(a.tenantId, a.requestKey, approval.trusteePersonKey, approval.wrapped, purpose),
    approval.signature,
  );
  if (!ok) throw new VaultCryptoError('verify', 'approval signature invalid');
  return unwrapWith(a.me.identity.privateKey, approval.wrapped, approvalAad(a.tenantId, a.requestKey, approval.trusteePersonKey, purpose));
}

/** Proves a private key belongs to a public key by an ECIES round trip; mismatch -> 'verify'. */
async function assertKeyMatches(priv: CryptoKey, publicKey: JsonWebKey): Promise<void> {
  try {
    const probe = crypto.getRandomValues(new Uint8Array(32));
    const aad = utf8('vault:v1|backup-probe');
    const back = await unwrapWith(priv, await wrapTo(publicKey, probe, aad), aad);
    if (back.length !== probe.length || back.some((b, i) => b !== probe[i])) throw new Error('mismatch');
  } catch {
    throw new VaultCryptoError('verify', 'private key does not match the backup public key');
  }
}

/**
 * Rebuilds the backup private key (extractable ECDH, `deriveBits`) from enough shares. A wrong or
 * insufficient combination fails with `VaultCryptoError('verify')`.
 */
export async function combineBackupKey(a: { shares: Uint8Array[]; publicKey: JsonWebKey }): Promise<CryptoKey> {
  let d: Uint8Array | undefined;
  try {
    try {
      const { combine } = await import('shamir-secret-sharing');
      d = await combine(a.shares);
      if (d.length !== 32) throw new Error('bad length');
      const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: a.publicKey.x, y: a.publicKey.y, d: toB64(d) }, ECDH, true, ['deriveBits']);
      await assertKeyMatches(key, a.publicKey);
      return key;
    } catch (e) {
      throw e instanceof VaultCryptoError && e.kind === 'verify' ? e : new VaultCryptoError('verify', 'shares do not rebuild the backup key');
    }
  } finally {
    d?.fill(0);
  }
}

/**
 * Moves every recovery share to a brand-new backup key (new id, new trustees). Each share is opened
 * with the old private key and re-granted at its own epoch.
 *
 * A share that is not trusted (wrong key id or epoch, a signature that does not verify) or does not open either
 * rejects the whole call naming its vault (VaultRecoveryShareError) or, with `dropUntrusted` (§15.3 skip-and-drop),
 * is left out and listed in `dropped`; the server then deletes it and flags its vault for rotation.
 */
export async function reshareBackupKey(a: {
  oldPrivate: CryptoKey;
  oldPublicKey: JsonWebKey;
  oldBackupKeyId: string;
  recoveryShares: RecoveryShareInput[];
  newTrustees: BackupTrustee[];
  threshold: number;
  dealer: UnlockedKeyset;
  dealerPersonKey: string;
  tenantId: string;
  dropUntrusted?: boolean;
}): Promise<{ next: BackupKeyMaterial; rewrapped: { vaultDocKey: string; share: VaultShareModel }[]; dropped: string[] }> {
  await assertKeyMatches(a.oldPrivate, a.oldPublicKey);
  const dropped: string[] = [];
  const bad = (vaultDocKey: string, message: string) => {
    if (!a.dropUntrusted) throw new VaultRecoveryShareError(vaultDocKey, message);
    dropped.push(vaultDocKey);
  };
  // verify every share before anything is re-signed: one forged share rejects the whole call, naming its vault
  // (VaultRecoveryShareError) — a garbled one that does not open, too — unless untrusted shares are dropped
  // (a share of a granter with replaced keys skips only the signature, never the key id / epoch checks)
  const trusted: RecoveryShareInput[] = [];
  for (const input of a.recoveryShares) {
    const { vaultDocKey, share, expectedEpoch, granterSigningKey, granterKeysReplaced } = input;
    const ok =
      share.backupKeyId === a.oldBackupKeyId &&
      share.keyEpoch === expectedEpoch &&
      (granterKeysReplaced || (!!granterSigningKey && await verifyBytes(
        granterSigningKey,
        shareSigningBytes({
          tenantId: a.tenantId,
          vaultDocKey,
          recipientPersonKey: VAULT_RECOVERY_SHARE_ID,
          keyEpoch: share.keyEpoch,
          wrapped: share.wrapped,
          backupKeyId: share.backupKeyId,
        }),
        share.signature,
      )));
    if (ok) trusted.push(input);
    else bad(vaultDocKey, 'recovery share not trusted');
  }
  const next = await createBackupKey({
    trustees: a.newTrustees,
    threshold: a.threshold,
    dealer: a.dealer,
    dealerPersonKey: a.dealerPersonKey,
    tenantId: a.tenantId,
  });
  const rewrapped: { vaultDocKey: string; share: VaultShareModel }[] = [];
  for (const { vaultDocKey, share } of trusted) {
    let vaultKey: Uint8Array;
    try {
      vaultKey = await unwrapWith(
        a.oldPrivate,
        share.wrapped,
        vaultAad({ tenantId: a.tenantId, vaultKey: vaultDocKey, slot: 'share:' + VAULT_RECOVERY_SHARE_ID, keyEpoch: share.keyEpoch }),
      );
    } catch {
      bad(vaultDocKey, 'recovery share does not open');
      continue;
    }
    try {
      rewrapped.push({
        vaultDocKey,
        share: await grantRecoveryShare({
          vaultKey,
          backupPublicKey: next.publicKey,
          backupKeyId: next.backupKeyId,
          granter: a.dealer,
          granterPersonKey: a.dealerPersonKey,
          tenantId: a.tenantId,
          vaultDocKey,
          keyEpoch: share.keyEpoch,
          previousKeys: share.previousKeys,
        }),
      });
    } finally {
      vaultKey.fill(0);
    }
  }
  return { next, rewrapped, dropped };
}

/** The fields of a new backup key document that the old backup key signs when trustees change (§7.3, R18). */
export interface BackupKeyDocToSign {
  tenantId: string;
  backupKeyId: string;
  publicKey: JsonWebKey;
  threshold: number;
  trusteePersonKeys: string[];
  /** §15: the member who dealt the key; signs the document with their account signing key */
  dealerPersonKey: string;
}

/**
 * Canonical bytes of a new backup key document:
 * `vault:v1:backupkey|tenant|backupKeyId|crv|x|y|threshold|trustee1,trustee2,…|dealerPersonKey`.
 * A field containing `|` or `,` (or a non-integer threshold) throws `VaultCryptoError('format')`.
 */
export function backupKeySigningBytes(doc: BackupKeyDocToSign): Uint8Array {
  const { crv, x, y } = doc.publicKey ?? {};
  const parts = [doc.tenantId, doc.backupKeyId, crv, x, y, ...(doc.trusteePersonKeys ?? []), doc.dealerPersonKey];
  for (const p of parts) {
    if (typeof p !== 'string' || p === '' || p.includes('|') || p.includes(',')) {
      throw new VaultCryptoError('format', 'backup key signing parts must be non-empty and contain neither "|" nor ","');
    }
  }
  if (!Number.isInteger(doc.threshold)) throw new VaultCryptoError('format', 'threshold must be an integer');
  return utf8(['vault:v1:backupkey', doc.tenantId, doc.backupKeyId, crv, x, y, String(doc.threshold), doc.trusteePersonKeys.join(','), doc.dealerPersonKey].join('|'));
}

/** The signed fields of a stored backup key document (its okey is the tenant id). */
export function backupKeyDocOf(b: VaultBackupKeyModel): BackupKeyDocToSign {
  return {
    tenantId: b.okey, backupKeyId: b.backupKeyId, publicKey: b.publicKey, threshold: b.threshold,
    trusteePersonKeys: b.trusteePersonKeys, dealerPersonKey: b.dealerPersonKey,
  };
}

/** §15: the dealer signs the backup key document with their account signing key. */
export function signBackupKeyDoc(dealer: UnlockedKeyset, doc: BackupKeyDocToSign): Promise<string> {
  return signBytes(dealer.signing.privateKey, backupKeySigningBytes(doc));
}

/** Verifies a {@link signBackupKeyDoc} signature. Never throws: malformed input is `false`. */
export async function verifyBackupKeyDoc(dealerSigningKey: JsonWebKey, doc: BackupKeyDocToSign, signature: string): Promise<boolean> {
  let bytes: Uint8Array;
  try {
    bytes = backupKeySigningBytes(doc);
  } catch {
    return false;
  }
  return verifyBytes(dealerSigningKey, bytes, signature);
}

/**
 * How far a stored backup key can be trusted: signed by its dealer, or not. There is no 'unsigned' state: every
 * backup key is created signed (rules `backupCreateOk`), so a document without a signature is as untrusted as one
 * whose signature fails (closed before the first deploy, §15.1).
 */
export type BackupKeyTrust = 'verified' | 'invalid';

/**
 * An empty `dealerSignature`, missing dealer keys or a failed verify → 'invalid',
 * always — also when the dealer replaced their keys since: nothing unsigned on the document (such as `updatedAt`)
 * may decide trust. `dealerKeys` must be `userKeys/{b.dealerPersonKey}` — the caller loads it from there only.
 */
export async function backupKeyTrust(b: VaultBackupKeyModel, dealerKeys: UserKeysModel | undefined): Promise<BackupKeyTrust> {
  if (!b.dealerSignature || !dealerKeys?.signingPublicKey) return 'invalid';
  return (await verifyBackupKeyDoc(dealerKeys.signingPublicKey, backupKeyDocOf(b), b.dealerSignature)) ? 'verified' : 'invalid';
}

const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' } as const;

/**
 * Proof that the signer holds the OLD backup private key: its scalar `d`, imported as ECDSA P-256, signs the new
 * document (raw P1363 signature, base64url). `oldPrivate` is the extractable ECDH key from {@link combineBackupKey}.
 */
export async function signBackupKeyProof(oldPrivate: CryptoKey, next: BackupKeyDocToSign): Promise<string> {
  const jwk = await crypto.subtle.exportKey('jwk', oldPrivate);
  try {
    const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d }, ECDSA, false, ['sign']);
    return await signBytes(key, backupKeySigningBytes(next));
  } finally {
    jwk.d = undefined;
  }
}

/** Verifies a {@link signBackupKeyProof} with the OLD stored public key. Never throws: malformed input is `false`. */
export async function verifyBackupKeyProof(oldPublicKey: JsonWebKey, next: BackupKeyDocToSign, proof: string): Promise<boolean> {
  let bytes: Uint8Array;
  try {
    bytes = backupKeySigningBytes(next);
  } catch {
    return false;
  }
  return verifyBytes(oldPublicKey, bytes, proof);
}

/**
 * A trustee opens their OWN trustee share (the requester of a recovery or a trustee change uses it as one of
 * the `t` parts): the dealer's signature is verified first (bad → 'verify'), then the raw Shamir part is
 * unwrapped. The caller zeroes the result.
 */
export async function openTrusteeShare(a: {
  myShare: TrusteeShareModel;
  me: UnlockedKeyset;
  myPersonKey: string;
  /** absent when the dealer's keys cannot be read: then `dealerKeysReplaced` must be set */
  dealerSigningKey: JsonWebKey | undefined;
  tenantId: string;
  /** R28(b), as in releaseShareTo: the part is only trusted through combineBackupKey's public-key match */
  dealerKeysReplaced?: boolean;
}): Promise<Uint8Array> {
  const { myShare } = a;
  const ok = !!a.dealerSigningKey && await verifyBytes(
    a.dealerSigningKey,
    trusteeSigningBytes(a.tenantId, myShare.backupKeyId, a.myPersonKey, myShare.wrapped),
    myShare.signature,
  );
  if (!ok && !a.dealerKeysReplaced) throw new VaultCryptoError('verify', 'trustee share signature invalid');
  return unwrapWith(a.me.identity.privateKey, myShare.wrapped, trusteeAad(a.tenantId, myShare.backupKeyId, a.myPersonKey));
}

/**
 * Opens a vault's `_recovery` share with the rebuilt backup private key (§7.2 step 4). Refuses with 'verify'
 * a share of another backup key or epoch, or one whose signature does not verify with its granter's signing
 * key (`grantedBy`, resolved by the caller — never assumed to be the caller). The caller zeroes the result.
 */
export async function openRecoveryShare(a: {
  share: VaultShareModel;
  backupPrivate: CryptoKey;
  granterSigningKey: JsonWebKey;
  tenantId: string;
  vaultDocKey: string;
  expectedEpoch: number;
  backupKeyId: string;
  /**
   * R28(a): given only when the granter replaced their account keys after granting. When the signature does
   * not verify, the unwrapped key is accepted only if this confirms it (e.g. vaultKeyOpensAnItem); else 'verify'.
   */
  confirmUnsigned?: (vaultKey: Uint8Array) => Promise<boolean>;
}): Promise<Uint8Array> {
  const { share } = a;
  if (share.keyEpoch !== a.expectedEpoch || share.backupKeyId !== a.backupKeyId) throw new VaultCryptoError('verify', 'recovery share of another epoch or backup key');
  const ok = await verifyBytes(
    a.granterSigningKey,
    shareSigningBytes({
      tenantId: a.tenantId, vaultDocKey: a.vaultDocKey, recipientPersonKey: VAULT_RECOVERY_SHARE_ID, keyEpoch: share.keyEpoch, wrapped: share.wrapped, backupKeyId: share.backupKeyId,
    }),
    share.signature,
  );
  if (!ok && !a.confirmUnsigned) throw new VaultCryptoError('verify', 'recovery share signature invalid');
  const vaultKey = await unwrapWith(
    a.backupPrivate,
    share.wrapped,
    vaultAad({ tenantId: a.tenantId, vaultKey: a.vaultDocKey, slot: 'share:' + VAULT_RECOVERY_SHARE_ID, keyEpoch: share.keyEpoch }),
  );
  if (!ok && !(await a.confirmUnsigned?.(vaultKey))) {
    vaultKey.fill(0);
    throw new VaultCryptoError('verify', 'unsigned recovery share not confirmed by the vault items');
  }
  return vaultKey;
}

/** What a trustee change hands to the `replaceBackupKey` op (§7.3, R18). */
export interface BackupKeyReplacement {
  newBackupKey: BackupKeyDocToSign;
  trusteeShares: Record<string, TrusteeShareModel>;
  /** vaultKey → its `_recovery` share re-wrapped to the new backup key */
  recoveryShares: Record<string, VaultShareModel>;
  /** §15.3 skip-and-drop: vaults whose `_recovery` share was not trusted or did not open (only with `dropUntrusted`) */
  droppedRecoveryShares: string[];
  /** the OLD backup key's signature over `backupKeySigningBytes(newBackupKey)` */
  proof: string;
  /** the dealer's account signature over `backupKeySigningBytes(newBackupKey)` (§15) */
  dealerSignature: string;
}

/**
 * The core of a trustee change (§7.3, R29) and of the renewal from a rebuilt key (§15): with the OLD backup private
 * key (it must match `oldPublicKey`), deals a new key to the new trustees (signed by `dealer`), re-wraps every
 * recovery share to it and signs the proof with the old key. The result holds no secret.
 */
export async function replaceBackupKeyWith(a: {
  oldPrivate: CryptoKey;
  oldPublicKey: JsonWebKey;
  oldBackupKeyId: string;
  recoveryShares: RecoveryShareInput[];
  newTrustees: BackupTrustee[];
  threshold: number;
  dealer: UnlockedKeyset;
  dealerPersonKey: string;
  tenantId: string;
  /** §15.3 skip-and-drop: leave out untrusted `_recovery` shares (listed in `droppedRecoveryShares`) instead of refusing */
  dropUntrusted?: boolean;
}): Promise<BackupKeyReplacement> {
  const { next, rewrapped, dropped } = await reshareBackupKey({
    oldPrivate: a.oldPrivate, oldPublicKey: a.oldPublicKey, oldBackupKeyId: a.oldBackupKeyId, recoveryShares: a.recoveryShares,
    newTrustees: a.newTrustees, threshold: a.threshold, dealer: a.dealer, dealerPersonKey: a.dealerPersonKey, tenantId: a.tenantId,
    dropUntrusted: a.dropUntrusted,
  });
  const newBackupKey: BackupKeyDocToSign = {
    tenantId: a.tenantId, backupKeyId: next.backupKeyId, publicKey: next.publicKey, threshold: a.threshold,
    trusteePersonKeys: a.newTrustees.map((t) => t.personKey), dealerPersonKey: a.dealerPersonKey,
  };
  const proof = await signBackupKeyProof(a.oldPrivate, newBackupKey);
  return {
    newBackupKey,
    trusteeShares: next.trusteeShares,
    recoveryShares: Object.fromEntries(rewrapped.map((x) => [x.vaultDocKey, x.share])),
    droppedRecoveryShares: dropped,
    proof,
    dealerSignature: next.dealerSignature,
  };
}

/**
 * {@link replaceBackupKeyWith} from `t` raw Shamir parts: rebuilds the OLD backup key first. Every part is zeroed
 * and the old private key dropped before this returns.
 */
export async function replaceBackupKeyFromParts(
  a: Omit<Parameters<typeof replaceBackupKeyWith>[0], 'oldPrivate'> & { parts: Uint8Array[] },
): Promise<BackupKeyReplacement> {
  let oldPrivate: CryptoKey | undefined;
  try {
    oldPrivate = await combineBackupKey({ shares: a.parts, publicKey: a.oldPublicKey });
    return await replaceBackupKeyWith({
      oldPrivate, oldPublicKey: a.oldPublicKey, oldBackupKeyId: a.oldBackupKeyId, recoveryShares: a.recoveryShares,
      newTrustees: a.newTrustees, threshold: a.threshold, dealer: a.dealer, dealerPersonKey: a.dealerPersonKey, tenantId: a.tenantId,
      dropUntrusted: a.dropUntrusted,
    });
  } finally {
    oldPrivate = undefined;
    for (const p of a.parts) p.fill(0);
  }
}
