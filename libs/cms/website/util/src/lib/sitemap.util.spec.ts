import { describe, expect, it } from 'vitest';
import { resolveSitemapTarget } from './sitemap.util';

describe('resolveSitemapTarget', () => {
  it('returns web when requested and a website exists', () => {
    expect(resolveSitemapTarget('web', true)).toBe('web');
  });
  it('falls back to app without a website', () => {
    expect(resolveSitemapTarget('web', false)).toBe('app');
  });
  it('defaults to app when undefined', () => {
    expect(resolveSitemapTarget(undefined, true)).toBe('app');
  });
  it('falls back to app for unknown values', () => {
    expect(resolveSitemapTarget('nonsense', true)).toBe('app');
  });
});

