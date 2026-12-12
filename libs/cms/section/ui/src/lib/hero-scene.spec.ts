import { describe, expect, it } from 'vitest';

import { heroSceneDrawable, heroSceneLayerAlt, heroSceneLayerSrc } from './hero-scene';

describe('heroSceneLayerSrc', () => {
  it('detects svg, also with a query or hash, case-insensitively', () => {
    expect(heroSceneLayerSrc('logo/scene/a.svg').svg).toBe(true);
    expect(heroSceneLayerSrc('logo/scene/a.SVG?v=2').svg).toBe(true);
    expect(heroSceneLayerSrc('logo/scene/a.svg#x').svg).toBe(true);
  });
  it('treats raster and look-alikes as not svg', () => {
    expect(heroSceneLayerSrc('a/b.jpg').svg).toBe(false);
    expect(heroSceneLayerSrc('a/b.svgz').svg).toBe(false);
    expect(heroSceneLayerSrc('a/svg/b.png').svg).toBe(false);
  });
});

describe('heroSceneDrawable', () => {
  it('skips layers without a url and keeps the order', () => {
    expect(heroSceneDrawable([{ url: 'a' }, { url: '' }, {}, { url: 'b' }]).map(l => l.url)).toEqual(['a', 'b']);
  });
});

describe('heroSceneLayerAlt', () => {
  it('returns the trimmed alt text, empty for a decorative layer', () => {
    expect(heroSceneLayerAlt({ altText: ' Berge ' })).toBe('Berge');
    expect(heroSceneLayerAlt({ altText: '  ' })).toBe('');
    expect(heroSceneLayerAlt({})).toBe('');
    expect(heroSceneLayerAlt(undefined)).toBe('');
  });
});
