import { describe, expect, it } from 'vitest';
import { compareAppVersions, forcedUpdateChannel, nativeUpdateRequired, webUpdateForced } from './app-version.util';

describe('compareAppVersions', () => {
  it('orders by the first differing part', () => {
    expect(compareAppVersions('7.52.0', '7.53.0')).toBeLessThan(0);
    expect(compareAppVersions('8.0.0', '7.99.99')).toBeGreaterThan(0);
  });
  it('compares numerically, not as text', () => {
    expect(compareAppVersions('7.9.0', '7.10.0')).toBeLessThan(0);
  });
  it('returns 0 for equal versions and treats missing parts as 0', () => {
    expect(compareAppVersions('7.52.1', '7.52.1')).toBe(0);
    expect(compareAppVersions('7.52', '7.52.0')).toBe(0);
  });
});

describe('nativeUpdateRequired', () => {
  const policy = { minVersion: '7.62.3', storeUrl: 'https://play.google.com/store/apps/details?id=org.bkaiser.scs' };
  const config = { native: { scs: { android: policy } } };

  it('returns the policy when the build is below the floor', () => {
    expect(nativeUpdateRequired(config, 'scs', 'android', '7.57.0')).toEqual(policy);
  });
  it('returns undefined at or above the floor', () => {
    expect(nativeUpdateRequired(config, 'scs', 'android', '7.62.3')).toBeUndefined();
    expect(nativeUpdateRequired(config, 'scs', 'android', '7.66.3')).toBeUndefined();
  });
  it('fails open when the doc, the app, the platform or the floor is missing', () => {
    expect(nativeUpdateRequired(undefined, 'scs', 'android', '7.0.0')).toBeUndefined();
    expect(nativeUpdateRequired({}, 'scs', 'android', '7.0.0')).toBeUndefined();
    expect(nativeUpdateRequired(config, 'p13', 'android', '7.0.0')).toBeUndefined();
    expect(nativeUpdateRequired(config, 'scs', 'ios', '7.0.0')).toBeUndefined();
    expect(nativeUpdateRequired({ native: { scs: { android: { storeUrl: 'x' } } } }, 'scs', 'android', '7.0.0')).toBeUndefined();
  });
  it('fails open on a floor that is not a plain version number', () => {
    for (const minVersion of ['', 'latest', '7.62', '7.62.3-beta', ' 7.62.3', 7 as unknown as string]) {
      expect(nativeUpdateRequired({ native: { scs: { android: { minVersion } } } }, 'scs', 'android', '1.0.0')).toBeUndefined();
    }
  });
});

describe('webUpdateForced', () => {
  it('forces a build below the floor', () => {
    expect(webUpdateForced({ minVersion: '7.71.0' }, '7.27.0')).toBe(true);
  });

  it('leaves a build at or above the floor alone', () => {
    expect(webUpdateForced({ minVersion: '7.71.0' }, '7.71.0')).toBe(false);
    expect(webUpdateForced({ minVersion: '7.71.0' }, '7.71.4')).toBe(false);
  });

  it('fails open without a config, a floor, or a plain version number', () => {
    expect(webUpdateForced(undefined, '7.27.0')).toBe(false);
    expect(webUpdateForced({}, '7.27.0')).toBe(false);
    expect(webUpdateForced({ minVersion: 'latest' }, '7.27.0')).toBe(false);
  });
});

describe('forcedUpdateChannel', () => {
  it('uses the service worker on the web', () => {
    expect(forcedUpdateChannel(false, true, false)).toBe('serviceWorker');
  });

  it('has no channel on the web without a service worker', () => {
    expect(forcedUpdateChannel(false, false, true)).toBeUndefined();
  });

  it('uses Live Updates in a native app that has the plugin, never the service worker', () => {
    expect(forcedUpdateChannel(true, false, true)).toBe('liveUpdate');
    expect(forcedUpdateChannel(true, true, true)).toBe('liveUpdate');
  });

  it('has no channel in a store build without the plugin', () => {
    expect(forcedUpdateChannel(true, true, false)).toBeUndefined();
  });
});
