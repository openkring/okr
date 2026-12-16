import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Proof that extractWebAddress found this picture for this web address. Without it fetchWebImage would load any picture
 * of the internet for whoever may call it. The API key only serves as key material: its purpose is mixed in first, and
 * neither it nor anything that leads back to it leaves the server.
 */
export function signImageUrl(secret: string, tenantId: string, addressKey: string, imageUrl: string): string {
  const key = createHmac('sha256', secret).update('web-extract:image').digest();
  return createHmac('sha256', key).update(JSON.stringify([tenantId, addressKey, imageUrl])).digest('base64url');
}

export function isImageSignature(signature: unknown, secret: string, tenantId: string, addressKey: string, imageUrl: string): boolean {
  if (typeof signature !== 'string' || !secret) return false;
  const given = Buffer.from(signature);
  const expected = Buffer.from(signImageUrl(secret, tenantId, addressKey, imageUrl));
  return given.length === expected.length && timingSafeEqual(given, expected);
}
