import { describe, expect, it } from 'vitest';
import { resolveSitemapTarget, SITEMAP_LEVELS } from './sitemap.util';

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

describe('SITEMAP_LEVELS', () => {
  it('starts with the navigation tree', () => {
    expect(SITEMAP_LEVELS[0]).toBe('nav');
  });
  it('cycles nav, 1, 2, 3, all', () => {
    expect([...SITEMAP_LEVELS]).toEqual(['nav', 1, 2, 3, 'all']);
  });
});
