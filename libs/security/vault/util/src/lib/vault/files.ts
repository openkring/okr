import { importAesKey, randomKey, toDecryptError } from '../crypto/aead';
import { fromB64, toB64, vaultAad } from '../crypto/encoding';
import { VaultCryptoError } from '../crypto/errors';

// Typed-array generics differ between DOM lib versions; WebCrypto accepts any BufferSource.
const bs = (b: Uint8Array) => b as unknown as BufferSource;

/** Spec 1.196 §5.4: an encrypted file may be at most 25 MB (the cap the bucket and the callable enforce). */
export const VAULT_FILE_CIPHER_MAX_BYTES = 25 * 1024 * 1024;
/** What encryption adds to a file: the 12-byte IV in front and the 16-byte GCM tag at the end. */
export const VAULT_FILE_CIPHER_OVERHEAD = 28;
/** The largest file a member may pick: its ciphertext must stay within {@link VAULT_FILE_CIPHER_MAX_BYTES}. */
export const VAULT_FILE_PLAINTEXT_MAX_BYTES = VAULT_FILE_CIPHER_MAX_BYTES - VAULT_FILE_CIPHER_OVERHEAD;

export interface FileContext {
  tenantId: string;
  vaultDocKey: string;
  fileId: string;
}

/**
 * The file key (DEK) is independent of the vault key epoch: it sits inside the encrypted item payload,
 * so a rotation re-encrypts the payload and never the file. The AAD binds the file to its vault and id
 * (slot `file:{fileId}`, epoch 0).
 */
const fileAad = (c: FileContext) => vaultAad({ tenantId: c.tenantId, vaultKey: c.vaultDocKey, slot: 'file:' + c.fileId, keyEpoch: 0 });

/** Encrypts a file with a fresh DEK; the result is `iv ‖ ciphertext ‖ tag`. */
export async function encryptFile(plain: Uint8Array, c: FileContext): Promise<{ dek: string; cipher: Uint8Array }> {
  if (plain.length > VAULT_FILE_PLAINTEXT_MAX_BYTES) throw new VaultCryptoError('format', 'file too large');
  const raw = randomKey();
  try {
    const key = await importAesKey(raw);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: bs(iv), additionalData: bs(fileAad(c)) }, key, bs(plain)));
    const cipher = new Uint8Array(iv.length + ct.length);
    cipher.set(iv, 0);
    cipher.set(ct, iv.length);
    return { dek: toB64(raw), cipher };
  } finally {
    raw.fill(0);
  }
}

/** Inverse of {@link encryptFile}; a wrong DEK, another vault or id, or a changed byte → `VaultCryptoError('decrypt')`. */
export async function decryptFile(dek: string, cipher: Uint8Array, c: FileContext): Promise<Uint8Array> {
  if (cipher.length < VAULT_FILE_CIPHER_OVERHEAD) throw new VaultCryptoError('format', 'file ciphertext too short');
  const raw = fromB64(dek);
  try {
    const key = await importAesKey(raw);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bs(cipher.subarray(0, 12)), additionalData: bs(fileAad(c)) }, key, bs(cipher.subarray(12)),
    );
    return new Uint8Array(plain);
  } catch (e) {
    throw toDecryptError(e);
  } finally {
    raw.fill(0);
  }
}
