import type { Argon2Params, AukWrap } from '@okr/shared-models';
import { fromB64, toB64 } from '../crypto/encoding';
import { VaultCryptoError } from '../crypto/errors';
import { importAesKey } from '../crypto/aead';
import { openAuk, sealAuk } from './wrap';

/** m is in KiB (64 MiB). */
export const ARGON2_DEFAULT: Argon2Params = { m: 65536, t: 3, p: 1 };

function checkParams(p: Argon2Params): void {
  const ok = (v: number, lo: number, hi: number) => Number.isInteger(v) && v >= lo && v <= hi;
  if (!p || !ok(p.m, 1024, 1048576) || !ok(p.t, 1, 10) || !ok(p.p, 1, 4)) throw new VaultCryptoError('format', 'argon2 parameters out of range');
}

/** 32-byte Argon2id hash; hash-wasm is loaded lazily so it stays out of the eager bundle. */
export async function deriveArgon2id(password: string, salt: Uint8Array, p: Argon2Params): Promise<Uint8Array> {
  checkParams(p);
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

