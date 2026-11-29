import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkRingRateLimit, isCallableAccount, VIDEO_RING_RATE_WINDOW_MS } from './video-call.facts';

describe('isCallableAccount', () => {
  it('refuses a kiosk-only account, caller or invitee', () => {
    expect(isCallableAccount({ uid: 'u1', roles: { kiosk: true } })).toBe(false);
    expect(isCallableAccount({ uid: 'u1', roles: { kiosk: true, registered: false } })).toBe(false);
  });

  it('accepts every other account, a kiosk with another role included', () => {
    expect(isCallableAccount({ uid: 'u1', roles: { registered: true } })).toBe(true);
    expect(isCallableAccount({ uid: 'u1', roles: { kiosk: true, admin: true } })).toBe(true);
    expect(isCallableAccount({ uid: 'u1' })).toBe(true);
  });
});

describe('checkRingRateLimit', () => {
  afterEach(() => vi.useRealTimers());

  it('allows 30 rings per hour and per uid, the 31st only after the hour', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-29T10:00:00.000Z'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (let i = 0; i < 30; i++) checkRingRateLimit('rate-uid');
    vi.setSystemTime(new Date('2026-11-29T10:59:00.000Z'));
    expect(() => checkRingRateLimit('rate-uid')).toThrow(/Too many requests/);
    checkRingRateLimit('other-uid');
    vi.setSystemTime(new Date(Date.parse('2026-11-29T10:00:00.000Z') + VIDEO_RING_RATE_WINDOW_MS));
    expect(() => checkRingRateLimit('rate-uid')).not.toThrow();
    warn.mockRestore();
  });
});
