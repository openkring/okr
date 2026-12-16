import { describe, expect, it } from 'vitest';

import { isPathAllowed } from './robots.util';

const A = 'WebAddressReader';

describe('isPathAllowed', () => {
  it('allows everything without rules', () => {
    expect(isPathAllowed('', '/a', A)).toBe(true);
    expect(isPathAllowed('User-agent: *\nDisallow:', '/a', A)).toBe(true);
  });
  it('refuses a disallowed path', () => {
    expect(isPathAllowed('User-agent: *\nDisallow: /', '/team', A)).toBe(false);
    expect(isPathAllowed('User-agent: *\nDisallow: /intern', '/team', A)).toBe(true);
  });
  it('prefers the group that names us', () => {
    const txt = 'User-agent: *\nDisallow: /\n\nUser-agent: webaddressreader\nDisallow: /intern';
    expect(isPathAllowed(txt, '/team', A)).toBe(true);
    expect(isPathAllowed(txt, '/intern/x', A)).toBe(false);
  });
  it('lets the longest rule win, and Allow in a tie', () => {
    expect(isPathAllowed('User-agent: *\nDisallow: /a\nAllow: /a/b', '/a/b/c', A)).toBe(true);
    expect(isPathAllowed('User-agent: *\nDisallow: /a\nAllow: /a', '/a', A)).toBe(true);
  });
  it('understands * and $', () => {
    expect(isPathAllowed('User-agent: *\nDisallow: /*.php$', '/x/index.php', A)).toBe(false);
    expect(isPathAllowed('User-agent: *\nDisallow: /*.php$', '/x/index.php?a=1', A)).toBe(true);
    expect(isPathAllowed('User-agent: *\nDisallow: /a*b', '/a-x-b-c', A)).toBe(false);
  });
});
