import type { Argon2Params, AukWrap } from '@okr/shared-models';
import { fromB64, toB64 } from '../crypto/encoding';
import { VaultCryptoError } from '../crypto/errors';
import { importAesKey } from '../crypto/aead';
import { openAuk, sealAuk } from './wrap';

/** m is in KiB (64 MiB). */
export const ARGON2_DEFAULT: Argon2Params = { m: 65536, t: 3, p: 1 };

/** 32-byte Argon2id hash; hash-wasm is loaded lazily so it stays out of the eager bundle. */
export async function deriveArgon2id(password: string, salt: Uint8Array, p: Argon2Params): Promise<Uint8Array> {
  const { argon2id } = await import('hash-wasm');
  return argon2id({ password, salt, parallelism: p.p, iterations: p.t, memorySize: p.m, hashLength: 32, outputType: 'binary' });
}

export async function wrapAukWithPassword(auk: Uint8Array, password: string, p: Argon2Params = ARGON2_DEFAULT): Promise<AukWrap> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await importAesKey(await deriveArgon2id(password, salt, p));
  return { method: 'password', salt: toB64(salt), kdf: { ...p }, box: await sealAuk(key, auk, 'password') };
}

/** Wrong password -> `VaultCryptoError('password')`. */
export async function unwrapAukWithPassword(w: AukWrap, password: string): Promise<Uint8Array> {
  if (!w.salt || !w.kdf) throw new VaultCryptoError('format', 'password wrap lacks salt or kdf');
  const key = await importAesKey(await deriveArgon2id(password, fromB64(w.salt), w.kdf));
  return openAuk(key, w.box, 'password', 'password');
}

