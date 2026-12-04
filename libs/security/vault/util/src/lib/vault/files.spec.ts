import { describe, expect, it } from 'vitest';
import { decryptFile, encryptFile, VAULT_FILE_CIPHER_MAX_BYTES, VAULT_FILE_CIPHER_OVERHEAD, VAULT_FILE_PLAINTEXT_MAX_BYTES } from './files';

const ctx = { tenantId: 'scs', vaultDocKey: 'v1', fileId: 'f1' };

describe('vault files', () => {
  it('round-trips a file and adds exactly 28 bytes', async () => {
    const plain = new TextEncoder().encode('Kontoauszug 2026');
    const { dek, cipher } = await encryptFile(plain, ctx);
    expect(cipher.length).toBe(plain.length + VAULT_FILE_CIPHER_OVERHEAD);
    expect(Array.from(await decryptFile(dek, cipher, ctx))).toEqual(Array.from(plain));
  });

  it('fails as decrypt for another file id, another vault or a changed byte', async () => {
    const { dek, cipher } = await encryptFile(new Uint8Array([1, 2, 3]), ctx);
    await expect(decryptFile(dek, cipher, { ...ctx, fileId: 'f2' })).rejects.toMatchObject({ kind: 'decrypt' });
    await expect(decryptFile(dek, cipher, { ...ctx, vaultDocKey: 'v2' })).rejects.toMatchObject({ kind: 'decrypt' });
    const bad = cipher.slice();
    bad[bad.length - 1] ^= 1;
    await expect(decryptFile(dek, bad, ctx)).rejects.toMatchObject({ kind: 'decrypt' });
  });

  it('keeps the plaintext cap 28 bytes below the 25 MB ciphertext cap', () => {
    expect(VAULT_FILE_PLAINTEXT_MAX_BYTES + VAULT_FILE_CIPHER_OVERHEAD).toBe(VAULT_FILE_CIPHER_MAX_BYTES);
  });
});
