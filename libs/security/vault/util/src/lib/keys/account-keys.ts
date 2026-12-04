import type { SealedBox } from '@okr/shared-models';
import { importAesKey, open, randomKey, seal } from '../crypto/aead';
import { fromUtf8, utf8 } from '../crypto/encoding';
import { VaultCryptoError } from '../crypto/errors';
import { generateIdentityKeyPair } from '../crypto/ecies';
import { generateSigningKeyPair } from '../crypto/sign';

export interface PublicKeys {
  identity: JsonWebKey;
  signing: JsonWebKey;
}

export interface UnlockedKeyset {
  identity: CryptoKeyPair;
  signing: CryptoKeyPair;
  publicKeys: PublicKeys;
}

const KEYSET_AAD = utf8('vault:v1:keyset');
const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' } as const;

const pubOf = (k: JsonWebKey): JsonWebKey => ({ kty: k.kty, crv: k.crv, x: k.x, y: k.y });
const samePub = (a: JsonWebKey, b: JsonWebKey) => a.crv === b.crv && a.x === b.x && a.y === b.y;

/** Fresh identity + signing key pairs and a random 32-byte account unlock key (AUK). */
export async function createAccountKeys(): Promise<{ keyset: UnlockedKeyset; auk: Uint8Array }> {
  const [identity, signing] = await Promise.all([generateIdentityKeyPair(), generateSigningKeyPair()]);
  const [i, s] = await Promise.all([crypto.subtle.exportKey('jwk', identity.publicKey), crypto.subtle.exportKey('jwk', signing.publicKey)]);
  return { keyset: { identity, signing, publicKeys: { identity: pubOf(i), signing: pubOf(s) } }, auk: randomKey() };
}

/** Seals `{ v: 1, identity, signing }` (private JWKs) under the AUK, AAD `vault:v1:keyset`. */
export async function sealKeyset(k: UnlockedKeyset, auk: Uint8Array): Promise<SealedBox> {
  const [identity, signing] = await Promise.all([
    crypto.subtle.exportKey('jwk', k.identity.privateKey),
    crypto.subtle.exportKey('jwk', k.signing.privateKey),
  ]);
  return seal(await importAesKey(auk), utf8(JSON.stringify({ v: 1, identity, signing })), KEYSET_AAD);
}

/**
 * Wrong AUK or tampering -> 'decrypt'. A keyset whose public parts differ from `publicKeys`
 * (or is malformed) -> 'verify' / 'format'.
 */
export async function openKeyset(box: SealedBox, auk: Uint8Array, publicKeys: PublicKeys): Promise<UnlockedKeyset> {
  const plain = await open(await importAesKey(auk), box, KEYSET_AAD);
  let idJwk: JsonWebKey, sgJwk: JsonWebKey;
  try {
    const parsed = JSON.parse(fromUtf8(plain)) as { v: number; identity: JsonWebKey; signing: JsonWebKey };
    if (parsed.v !== 1) throw new Error('version');
    idJwk = parsed.identity;
    sgJwk = parsed.signing;
  } catch {
    throw new VaultCryptoError('format', 'malformed keyset');
  }
  if (!samePub(idJwk, publicKeys.identity) || !samePub(sgJwk, publicKeys.signing)) throw new VaultCryptoError('verify', 'keyset does not match public keys');
  try {
    // identity private key must stay extractable: unwrapWith reads its public part via exportKey.
    const [idPriv, sgPriv, idPub, sgPub] = await Promise.all([
      crypto.subtle.importKey('jwk', idJwk, ECDH, true, ['deriveBits']),
      crypto.subtle.importKey('jwk', sgJwk, ECDSA, true, ['sign']),
      crypto.subtle.importKey('jwk', pubOf(publicKeys.identity), ECDH, true, []),
      crypto.subtle.importKey('jwk', pubOf(publicKeys.signing), ECDSA, true, ['verify']),
    ]);
    return {
      identity: { privateKey: idPriv, publicKey: idPub },
      signing: { privateKey: sgPriv, publicKey: sgPub },
      publicKeys: { identity: pubOf(publicKeys.identity), signing: pubOf(publicKeys.signing) },
    };
  } catch {
    throw new VaultCryptoError('format', 'malformed keyset');
  }
}
