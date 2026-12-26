import { describe, expect, it } from 'vitest';

import { asGuestBrowser, asGuestOs, guestDeviceOf, isGuestBrowserId, isSameVisit, VISIT_GAP_MS } from './journal-guest-device.util';

const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1';
const MAC_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const WINDOWS_EDGE = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';
const ANDROID_SAMSUNG = 'Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36';
const LINUX_FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';

describe('guestDeviceOf', () => {
  it('recognises Safari on an iPhone', () => {
    expect(guestDeviceOf(IPHONE_SAFARI, 5)).toEqual({ os: 'iOS', browser: 'Safari' });
  });

  it('tells an iPad with a Macintosh user agent by its touch points', () => {
    expect(guestDeviceOf(MAC_SAFARI, 5)).toEqual({ os: 'iPadOS', browser: 'Safari' });
    expect(guestDeviceOf(MAC_SAFARI, 0)).toEqual({ os: 'macOS', browser: 'Safari' });
  });

  it('recognises Chrome on an iPhone', () => {
    expect(guestDeviceOf(IPHONE_CHROME, 5)).toEqual({ os: 'iOS', browser: 'Chrome' });
  });

  it('recognises Edge on Windows', () => {
    expect(guestDeviceOf(WINDOWS_EDGE, 0)).toEqual({ os: 'Windows', browser: 'Edge' });
  });

  it('recognises Samsung Internet on Android', () => {
    expect(guestDeviceOf(ANDROID_SAMSUNG, 5)).toEqual({ os: 'Android', browser: 'Samsung Internet' });
  });

  it('recognises Firefox on Linux', () => {
    expect(guestDeviceOf(LINUX_FIREFOX, 0)).toEqual({ os: 'Linux', browser: 'Firefox' });
  });

  it('answers other for an empty user agent', () => {
    expect(guestDeviceOf('', 0)).toEqual({ os: 'other', browser: 'other' });
  });
});

describe('asGuestOs / asGuestBrowser', () => {
  it('keeps known values', () => {
    expect(asGuestOs('iPadOS')).toBe('iPadOS');
    expect(asGuestBrowser('Samsung Internet')).toBe('Samsung Internet');
  });

  it('turns anything else into other', () => {
    expect(asGuestOs('<b>')).toBe('other');
    expect(asGuestOs(undefined)).toBe('other');
    expect(asGuestBrowser('<b>')).toBe('other');
    expect(asGuestBrowser(7)).toBe('other');
  });
});

describe('isSameVisit', () => {
  const last = '2026-12-26T10:00:00.000Z';

  it('lasts up to and including 30 minutes', () => {
    expect(VISIT_GAP_MS).toBe(30 * 60 * 1000);
    expect(isSameVisit(last, '2026-12-26T10:30:00.000Z')).toBe(true);
    expect(isSameVisit(last, '2026-12-26T10:30:01.000Z')).toBe(false);
  });
});

describe('isGuestBrowserId', () => {
  it('accepts a UUID', () => {
    expect(isGuestBrowserId('3f2504e0-4f89-41d3-9a0c-0305e82c3301')).toBe(true);
  });

  it('refuses anything else a browser storage may hold', () => {
    for (const value of [null, undefined, '', 'guest', '3f2504e0-4f89-41d3-9a0c', ' 3f2504e0-4f89-41d3-9a0c-0305e82c3301']) {
      expect(isGuestBrowserId(value)).toBe(false);
    }
  });
});
