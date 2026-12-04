import { Injectable } from '@angular/core';
import { Capacitor } from '@capacitor/core';

const b64urlToBytes = (s: string): Uint8Array => {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
};
const buf = (b: Uint8Array) => b as unknown as BufferSource;

interface PrfExtensionResults {
  prf?: { enabled?: boolean; results?: { first?: ArrayBuffer | ArrayBufferView } };
}

/**
 * The WebAuthn PRF extension for unlocking the vault with a passkey (spec 1.196 §5.2). A plain
 * `navigator.credentials.get` — no server ceremony: the PRF output is the secret, the assertion
 * itself is never verified. Phase 1 web only: whether PRF survives the native passkey shim is
 * unknown, so native apps unlock with password or kit.
 */
@Injectable({ providedIn: 'root' })
export class PasskeyPrfService {
  /** Can this device try a passkey unlock? Final support is learned at the first `evaluate`. */
  public async isAvailable(): Promise<boolean> {
    if (Capacitor.isNativePlatform()) return false;
    if (typeof window === 'undefined' || typeof PublicKeyCredential === 'undefined' || !navigator.credentials?.get) return false;
    const pkc = PublicKeyCredential as unknown as { getClientCapabilities?: () => Promise<Record<string, boolean>> };
    if (typeof pkc.getClientCapabilities !== 'function') return true;
    try {
      const caps = await pkc.getClientCapabilities();
      return caps['extension:prf'] !== false;
    } catch {
      return true;
    }
  }

  /**
   * Asks a passkey for its PRF output over `salt`.
   * @param credentialIds base64url credential ids to allow; undefined = any discoverable passkey of this host
   * @returns the credential used and its 32-byte PRF output, or undefined when the passkey gave no PRF
   *          result (no support). A cancelled ceremony rejects with the browser's DOMException.
   */
  public async evaluate(credentialIds: string[] | undefined, salt: Uint8Array): Promise<{ credentialId: string; output: ArrayBuffer } | undefined> {
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const cred = (await navigator.credentials.get({
      publicKey: {
        challenge: buf(challenge),
        userVerification: 'required',
        timeout: 60_000,
        ...(credentialIds?.length ? { allowCredentials: credentialIds.map((id) => ({ type: 'public-key' as const, id: buf(b64urlToBytes(id)) })) } : {}),
        extensions: { prf: { eval: { first: buf(salt) } } } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null;
    if (!cred) return undefined;
    const first = (cred.getClientExtensionResults() as PrfExtensionResults).prf?.results?.first;
    if (!first) return undefined;
    const output = first instanceof ArrayBuffer
      ? first
      : (first.buffer as ArrayBuffer).slice(first.byteOffset, first.byteOffset + first.byteLength);
    return { credentialId: cred.id, output };
  }
}
