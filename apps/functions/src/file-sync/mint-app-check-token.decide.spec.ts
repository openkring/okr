import { describe, expect, it } from 'vitest';

import { decideMint, MINT_LIMIT_PER_HOUR } from './mint-app-check-token.decide';

const USER = { tenants: ['scs'], roles: { admin: true } };

describe('decideMint', () => {
  it('refuses a caller without a uid', () => {
    expect(decideMint({ userDoc: USER, callsLastHour: 0, appIdConfigured: true })).toEqual({ ok: false, code: 'unauthenticated' });
  });

  it('refuses a caller whose users doc is missing', () => {
    expect(decideMint({ uid: 'u1', callsLastHour: 0, appIdConfigured: true })).toEqual({ ok: false, code: 'permission-denied' });
  });

  it('refuses a disabled user', () => {
    expect(decideMint({ uid: 'u1', userDoc: { ...USER, disabled: true }, callsLastHour: 0, appIdConfigured: true })).toEqual({ ok: false, code: 'permission-denied' });
  });

  it('treats a missing disabled field (legacy doc) as enabled', () => {
    expect(decideMint({ uid: 'u1', userDoc: { roles: { admin: true } }, callsLastHour: 0, appIdConfigured: true })).toEqual({ ok: true });
  });

  it('refuses a member who is not admin, so an earlier Mac session stops syncing', () => {
    for (const userDoc of [{ tenants: ['scs'] }, { tenants: ['scs'], roles: {} }, { tenants: ['scs'], roles: { registered: true, privileged: true } }, { tenants: ['scs'], roles: { admin: false } }]) {
      expect(decideMint({ uid: 'u1', userDoc, callsLastHour: 0, appIdConfigured: true })).toEqual({ ok: false, code: 'permission-denied' });
    }
  });

  it('refuses at the hourly limit', () => {
    expect(MINT_LIMIT_PER_HOUR).toBe(30);
    expect(decideMint({ uid: 'u1', userDoc: USER, callsLastHour: 30, appIdConfigured: true })).toEqual({ ok: false, code: 'resource-exhausted' });
  });

  it('allows one call below the limit', () => {
    expect(decideMint({ uid: 'u1', userDoc: USER, callsLastHour: 29, appIdConfigured: true })).toEqual({ ok: true });
  });

  it('fails the precondition when the Web App id is not configured', () => {
    expect(decideMint({ uid: 'u1', userDoc: USER, callsLastHour: 0, appIdConfigured: false })).toEqual({ ok: false, code: 'failed-precondition' });
  });

  it('checks the caller before the configuration', () => {
    expect(decideMint({ callsLastHour: 0, appIdConfigured: false })).toEqual({ ok: false, code: 'unauthenticated' });
  });
});
