export const KEY_BYTES = 32;

/** Decodes a base64 key; throws unless it is exactly 32 bytes (guards against an unset secret). */
export function decodeKey(keyB64: string): Buffer {
  const key = Buffer.from(keyB64, 'base64');
  if (key.length !== KEY_BYTES) {
    throw new Error('Invalid key: expected 32 bytes (base64)');
  }
  return key;
}
