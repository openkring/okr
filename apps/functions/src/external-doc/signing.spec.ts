import { createHmac, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { channelToken, OAuthState, signState, verifyChannelToken, verifyState } from './signing';

const key = () => randomBytes(32).toString('base64');
const state = (): OAuthState => ({
  uid: 'u1',
  tenantId: 'scs',
  returnOrigin: 'https://app.example.org',
  exp: 2_000_000,
  nonce: 'n1',
});

describe('signState / verifyState', () => {
  it('round-trips', () => {
    const k = key();
    expect(verifyState(signState(state(), k), k, 1_000_000)).toEqual(state());
  });

  it('returns undefined when expired', () => {
    const k = key();
    const s = state();
    expect(verifyState(signState(s, k), k, s.exp + 1)).toBeUndefined();
  });

  it('returns undefined when payload is altered', () => {
    const k = key();
    const [, sig] = signState(state(), k).split('.');
    const other = Buffer.from(JSON.stringify({ ...state(), uid: 'evil' })).toString('base64url');
    expect(verifyState(`${other}.${sig}`, k, 1)).toBeUndefined();
  });

  it('returns undefined when the signature has trailing junk appended', () => {
    const k = key();
    expect(verifyState(signState(state(), k) + '!', k, 1)).toBeUndefined();
  });

  it('returns undefined with another key', () => {
    expect(verifyState(signState(state(), key()), key(), 1)).toBeUndefined();
  });

  it('never throws on malformed input', () => {
    const k = key();
    for (const bad of ['', '.', 'a', 'a.b', 'a.b.c', '!!!.???', '\u0000']) {
      expect(verifyState(bad, k, 1)).toBeUndefined();
    }
    const payload = Buffer.from('not json').toString('base64url');
    const sig = createHmac('sha256', Buffer.from(k, 'base64')).update('state:' + payload).digest('base64url');
    expect(verifyState(`${payload}.${sig}`, k, 1)).toBeUndefined();
  });

  it('returns undefined for a validly signed but ill-shaped payload', () => {
    const k = key();
    const payload = Buffer.from(JSON.stringify({ uid: 1 })).toString('base64url');
    const sig = createHmac('sha256', Buffer.from(k, 'base64')).update('state:' + payload).digest('base64url');
    expect(verifyState(`${payload}.${sig}`, k, 1)).toBeUndefined();
  });
});

describe('channelToken', () => {
  it('verifies for its own id and fails for another', () => {
    const k = key();
    const t = channelToken('chan-1', k);
    expect(t).toMatch(/^[0-9a-f]+$/);
    expect(t.length).toBeLessThanOrEqual(256);
    expect(verifyChannelToken('chan-1', t, k)).toBe(true);
    expect(verifyChannelToken('chan-1x', t, k)).toBe(false);
    expect(verifyChannelToken('chan-1', t, key())).toBe(false);
    expect(verifyChannelToken('chan-1', t.slice(1), k)).toBe(false);
    expect(verifyChannelToken('chan-1', '', k)).toBe(false);
  });

  it('domain-separates state and channel signatures', () => {
    const k = key();
    const payload = Buffer.from(JSON.stringify(state())).toString('base64url');
    const asChannelSig = createHmac('sha256', Buffer.from(k, 'base64')).update('channel:' + payload).digest('base64url');
    expect(verifyState(`${payload}.${asChannelSig}`, k, 1)).toBeUndefined();
    const stateSig = signState(state(), k).split('.')[1];
    const stateSigHex = Buffer.from(stateSig, 'base64url').toString('hex');
    expect(verifyChannelToken(payload, stateSigHex, k)).toBe(false);
  });
});
