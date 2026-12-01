import { describe, expect, it } from 'vitest';

import { mintUrl, parseMintResponse } from './firebase';

const CFG = { apiKey: 'k', authDomain: 'd', projectId: 'demo', storageBucket: 'b', appId: 'a' };

describe('mintUrl', () => {
  it('targets the europe-west6 callable', () => {
    expect(mintUrl(CFG)).toBe('https://europe-west6-demo.cloudfunctions.net/mintFileSyncAppCheckToken');
  });

  it('targets the functions emulator when configured', () => {
    expect(mintUrl({ ...CFG, emulator: { functions: '127.0.0.1:8713' } })).toBe('http://127.0.0.1:8713/demo/europe-west6/mintFileSyncAppCheckToken');
  });
});

describe('parseMintResponse', () => {
  it('returns the App Check token of a callable result', () => {
    expect(parseMintResponse({ result: { token: 't', expireTimeMillis: 123 } })).toEqual({ token: 't', expireTimeMillis: 123 });
  });

  it('throws with the callable status on an error result', () => {
    expect(() => parseMintResponse({ error: { status: 'RESOURCE_EXHAUSTED', message: 'limit' } })).toThrow(/RESOURCE_EXHAUSTED/);
  });

  it('throws on a malformed result', () => {
    expect(() => parseMintResponse({ result: { token: 1 } })).toThrow();
    expect(() => parseMintResponse(null)).toThrow();
  });
});
