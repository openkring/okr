import { describe, expect, it, vi } from 'vitest';
import { chatCollapseId, deviceBadgeWithin, withChatCollapseId } from './push';

describe('chatCollapseId', () => {
  it('is stable per event, differs between events and fits APNs (64 bytes)', () => {
    const a = chatCollapseId('$event-a:bkchat.etke.host');
    expect(chatCollapseId('$event-a:bkchat.etke.host')).toBe(a);
    expect(chatCollapseId('$event-b:bkchat.etke.host')).not.toBe(a);
    expect(Buffer.byteLength(a)).toBeLessThanOrEqual(64);
  });
});

describe('withChatCollapseId', () => {
  it('adds the header next to the existing APNs headers', () => {
    const msg = withChatCollapseId({ token: 't', apns: { headers: { 'apns-priority': '10' } } }, '$e');
    expect(msg.apns.headers).toEqual({ 'apns-priority': '10', 'apns-collapse-id': chatCollapseId('$e') });
  });
  it('leaves a message without apns alone', () => {
    const msg = { token: 't' } as { token: string; apns?: { headers?: Record<string, string> } };
    expect(withChatCollapseId(msg, '$e')).toBe(msg);
  });
});

describe('deviceBadgeWithin', () => {
  const target = { token: 'T', uid: 'u', platform: 'ios' as const };
  it('returns the device sum', async () => {
    const read = vi.fn(async () => () => 9);
    expect(await deviceBadgeWithin(target, 2, read)).toBe(9);
  });
  it('keeps the own sum when the device sum is unknown, fails or is slow', async () => {
    expect(await deviceBadgeWithin(target, 2, vi.fn(async () => () => undefined))).toBe(2);
    expect(await deviceBadgeWithin(target, 2, vi.fn(async () => { throw new Error('x'); }))).toBe(2);
    expect(await deviceBadgeWithin(target, 2, vi.fn(() => new Promise<never>(() => undefined)), 10)).toBe(2);
  });
});
