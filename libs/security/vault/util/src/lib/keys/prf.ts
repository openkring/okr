import type { AukWrap } from '@okr/shared-models';
import { utf8 } from '../crypto/encoding';
import { hkdfAesKey, openAuk, sealAuk } from './wrap';

const INFO = 'vault:v1:prf';

/** SHA-256(`vault:v1:prf:` + tenantId). Async because SubtleCrypto.digest is. */
export async function VAULT_PRF_SALT(tenantId: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(`vault:v1:prf:${tenantId}`) as unknown as BufferSource));
}

export async function wrapAukWithPrf(auk: Uint8Array, prfOutput: ArrayBuffer, credentialId: string): Promise<AukWrap> {
  const key = await hkdfAesKey(new Uint8Array(prfOutput), INFO);
  return { method: 'passkey', credentialId, box: await sealAuk(key, auk, 'passkey') };
}

/** A wrong PRF output surfaces as `VaultCryptoError('decrypt')` (no user-typed secret involved). */
export async function unwrapAukWithPrf(w: AukWrap, prfOutput: ArrayBuffer): Promise<Uint8Array> {
  const key = await hkdfAesKey(new Uint8Array(prfOutput), INFO);
  return openAuk(key, w.box, 'passkey', 'decrypt');
}
