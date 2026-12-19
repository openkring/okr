import { beforeEach, describe, expect, it, vi } from 'vitest';

import { googleMapsHeaders, googleMapsKey, usesIosMapsKey } from './google-maps-key';

const cap = vi.hoisted(() => ({ platform: 'web' }));
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => cap.platform } }));
vi.mock('@capacitor/app', () => ({ App: { getInfo: async () => ({ id: 'org.bkaiser.scs' }) } }));

const both = { gmapKey: 'web', gmapIosKey: 'ios' };

describe('google maps key', () => {
  beforeEach(() => { cap.platform = 'web'; });

  it('uses the website key in browsers and on Android, without headers', async () => {
    for (const platform of ['web', 'android']) {
      cap.platform = platform;
      expect(googleMapsKey(both)).toBe('web');
      expect(await googleMapsHeaders(both)).toEqual({});
    }
  });

  it('uses the iOS key with the bundle id in an iOS app', async () => {
    cap.platform = 'ios';
    expect(usesIosMapsKey(both)).toBe(true);
    expect(googleMapsKey(both)).toBe('ios');
    expect(await googleMapsHeaders(both)).toEqual({ 'X-Ios-Bundle-Identifier': 'org.bkaiser.scs' });
  });

  it('stays on the website key on iOS until an iOS key is set', async () => {
    cap.platform = 'ios';
    expect(googleMapsKey({ gmapKey: 'web', gmapIosKey: '' })).toBe('web');
    expect(await googleMapsHeaders({ gmapKey: 'web' })).toEqual({});
    expect(googleMapsKey(undefined)).toBe('');
  });
});
