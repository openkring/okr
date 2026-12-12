import { createHmac, timingSafeEqual } from 'node:crypto';

const KEY_BYTES = 32;

export interface OAuthState {
  uid: string;
  tenantId: string;
  returnOrigin: string;
  exp: number;
  nonce: string;
}

function decodeKey(keyB64: string): Buffer {
  const key = Buffer.from(keyB64, 'base64');
  if (key.length !== KEY_BYTES) {
    throw new Error('Invalid key: expected 32 bytes (base64)');
  }
  return key;
}

function safeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

function hmac(key: Buffer, domain: string, data: string): Buffer {
  return createHmac('sha256', key).update(`${domain}:${data}`).digest();
}

function isOAuthState(v: unknown): v is OAuthState {
  if (typeof v !== 'object' || v === null) return false;
  const s = v as Record<string, unknown>;
  return (
    typeof s['uid'] === 'string' &&
    typeof s['tenantId'] === 'string' &&
    typeof s['returnOrigin'] === 'string' &&
    typeof s['exp'] === 'number' &&
    Number.isFinite(s['exp']) &&
    typeof s['nonce'] === 'string'
  );
}

/** `base64url(JSON payload).base64url(HMAC-SHA256(key, 'state:' + payloadPart))` */
export function signState(p: OAuthState, keyB64: string): string {
  const key = decodeKey(keyB64);
  const payload = Buffer.from(JSON.stringify(p), 'utf8').toString('base64url');
  return `${payload}.${hmac(key, 'state', payload).toString('base64url')}`;
}

/** Returns the state if signature is valid and not expired; undefined on anything else (never throws). */
export function verifyState(s: string, keyB64: string, nowMs: number): OAuthState | undefined {
  try {
    const parts = s.split('.');
    if (parts.length !== 2) return undefined;
    const [payload, sig] = parts;
    const expected = hmac(decodeKey(keyB64), 'state', payload);
    if (!safeEqual(expected, Buffer.from(sig, 'base64url'))) return undefined;
    const parsed: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!isOAuthState(parsed)) return undefined;
    if (nowMs > parsed.exp) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

/** Hex HMAC-SHA256 over `'channel:' + channelId` (64 chars). */
export function channelToken(channelId: string, keyB64: string): string {
  return hmac(decodeKey(keyB64), 'channel', channelId).toString('hex');
}

export function verifyChannelToken(channelId: string, token: string, keyB64: string): boolean {
  try {
    const expected = Buffer.from(channelToken(channelId, keyB64), 'utf8');
    return safeEqual(expected, Buffer.from(token, 'utf8'));
  } catch {
    return false;
  }
}
