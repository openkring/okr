import { describe, expect, it } from 'vitest';

import { buildModelDeepLink, qrAliasOriginal } from './qr-code-deep-link';

describe('buildModelDeepLink', () => {
  it('builds the detail route of a routable model', () => {
    expect(buildModelDeepLink('https://app.seeclub.org', 'group', 'abc123')).toBe('https://app.seeclub.org/group/abc123');
    expect(buildModelDeepLink('https://app.seeclub.org', 'person', 'p1')).toBe('https://app.seeclub.org/person/p1');
    expect(buildModelDeepLink('https://app.seeclub.org', 'whiteboard', 'w1')).toBe('https://app.seeclub.org/whiteboard/w1');
  });

  it('drops trailing slashes of the origin', () => {
    expect(buildModelDeepLink('https://x.ch//', 'group', 'g')).toBe('https://x.ch/group/g');
  });

  it('encodes the key', () => {
    expect(buildModelDeepLink('https://x.ch', 'group', 'a b/c')).toBe('https://x.ch/group/a%20b%2Fc');
  });

  it('returns empty for a model type without a detail route', () => {
    expect(buildModelDeepLink('https://x.ch', 'calevent', 'e1')).toBe('');
    expect(buildModelDeepLink('https://x.ch', 'unknown', 'e1')).toBe('');
  });

  it('returns empty for an empty origin or key', () => {
    expect(buildModelDeepLink('', 'group', 'g')).toBe('');
    expect(buildModelDeepLink('https://x.ch', 'group', '')).toBe('');
  });
});

describe('qrAliasOriginal', () => {
  it('is stable per record and prefixed', () => {
    expect(qrAliasOriginal('group', 'abc')).toBe('qr.group.abc');
    expect(qrAliasOriginal('group', 'abc')).toBe(qrAliasOriginal('group', 'abc'));
  });
});
