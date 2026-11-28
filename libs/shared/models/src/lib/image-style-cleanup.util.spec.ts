import { describe, expect, it } from 'vitest';

import { cleanStoredImageStyles, hasArticleBlocks, isFixedHeight } from './image-style-cleanup.util';

const FULL = { imgIxParams: '', width: '100%', height: 'auto', border: '1px solid', borderRadius: '4px', isThumbnail: false, slot: 'none', action: 2 };

describe('isFixedHeight', () => {
  it('is true for a real size only', () => {
    expect(isFixedHeight('300px')).toBe(true);
    expect(isFixedHeight('250')).toBe(true);
    expect(isFixedHeight('auto')).toBe(false);
    expect(isFixedHeight(' auto ')).toBe(false);
    expect(isFixedHeight('')).toBe(false);
    expect(isFixedHeight(undefined)).toBe(false);
  });
});

describe('hasArticleBlocks', () => {
  it('is true only with a blocks list', () => {
    expect(hasArticleBlocks({ properties: { blocks: [] } })).toBe(true);
    expect(hasArticleBlocks({ properties: { imageStyle: {} } })).toBe(false);
    expect(hasArticleBlocks(undefined)).toBe(false);
  });
});

describe('cleanStoredImageStyles', () => {
  it('removes the retired fields from a section style and counts them', () => {
    const doc = { type: 'album', properties: { imageStyle: { ...FULL, sizes: '50vw', fill: false, hasPriority: true, zoomFactor: 2, showTitle: false, showSource: false } } };
    const r = cleanStoredImageStyles(doc);
    expect(r.value).toEqual({ type: 'album', properties: { imageStyle: FULL } });
    expect(r.styles).toBe(1);
    expect(r.removed).toEqual({ sizes: 1, fill: 1, hasPriority: 1, zoomFactor: 1, showTitle: 1, showSource: 1 });
    expect(r.heightReset).toBe(0);
  });

  it('does not change the input', () => {
    const doc = { properties: { imageStyle: { ...FULL, sizes: '50vw' } } };
    cleanStoredImageStyles(doc);
    expect(doc.properties.imageStyle.sizes).toBe('50vw');
  });

  it('returns the same object when there is nothing to clean', () => {
    const doc = { properties: { imageStyle: FULL, blocks: [{ type: 'text', html: '<p></p>' }] } };
    const r = cleanStoredImageStyles(doc);
    expect(r.value).toBe(doc);
    expect(r.styles).toBe(0);
  });

  it('cleans styles in blocks and in the blocks of columns', () => {
    const doc = { properties: { blocks: [
      { id: 'a', type: 'image', imageStyle: { zoomFactor: 3, width: '50%' } },
      { id: 'c', type: 'columns', columns: [{ size: 6, blocks: [{ id: 'g', type: 'gallery', imageStyle: { sizes: '100vw' } }] }, { size: 6, blocks: [] }] },
    ] } };
    const r = cleanStoredImageStyles(doc);
    expect(r.value).toEqual({ properties: { blocks: [
      { id: 'a', type: 'image', imageStyle: { width: '50%' } },
      { id: 'c', type: 'columns', columns: [{ size: 6, blocks: [{ id: 'g', type: 'gallery', imageStyle: {} }] }, { size: 6, blocks: [] }] },
    ] } });
    expect(r.styles).toBe(2);
  });

  it('keeps a fixed height with fill: it is the crop it always was', () => {
    const r = cleanStoredImageStyles({ imageStyle: { ...FULL, height: '300px', fill: true } });
    expect(r.value).toEqual({ imageStyle: { ...FULL, height: '300px' } });
    expect(r.heightReset).toBe(0);
  });

  it('turns a fixed height without fill into the whole image: auto in a full style, left out in a partial one', () => {
    expect(cleanStoredImageStyles({ imageStyle: { ...FULL, height: '300px', fill: false } }).value).toEqual({ imageStyle: FULL });
    const partial = cleanStoredImageStyles({ imageStyle: { height: '200px', width: '50%', zoomFactor: 2 } });
    expect(partial.value).toEqual({ imageStyle: { width: '50%' } });
    expect(partial.heightReset).toBe(1);
  });

  it('leaves a fixed height alone once the style is cleaned (a second run, or a style the new app stored)', () => {
    const first = cleanStoredImageStyles({ imageStyle: { ...FULL, height: '160', fill: true, sizes: '50vw' } });
    expect(first.value).toEqual({ imageStyle: { ...FULL, height: '160' } });
    const second = cleanStoredImageStyles(first.value);
    expect(second.value).toBe(first.value);
    expect(second.heightReset).toBe(0);
    const stored = { properties: { blocks: [{ id: 'a', type: 'image', imageStyle: { height: '200px' } }] } };
    expect(cleanStoredImageStyles(stored).value).toBe(stored);
  });

  it('keeps the height of a thumbnail and when asked to (hero)', () => {
    const thumb = { ...FULL, height: '80px', isThumbnail: true, fill: false };
    expect(cleanStoredImageStyles({ imageStyle: thumb }).value).toEqual({ imageStyle: { ...FULL, height: '80px', isThumbnail: true } });
    expect(cleanStoredImageStyles({ imageStyle: { ...FULL, height: '120px' } }, { keepHeight: true }).value).toEqual({ imageStyle: { ...FULL, height: '120px' } });
  });

  it('keeps the classic style of an article with blocks byte-identical when asked to, and cleans its blocks', () => {
    const classic = { ...FULL, sizes: '50vw', height: '300px' };
    const doc = { properties: { imageStyle: classic, blocks: [{ id: 'a', type: 'image', imageStyle: { zoomFactor: 3 } }] } };
    const r = cleanStoredImageStyles(doc, { keepClassicStyle: true });
    expect(r.value).toEqual({ properties: { imageStyle: classic, blocks: [{ id: 'a', type: 'image', imageStyle: {} }] } });
    expect((r.value as typeof doc).properties.imageStyle).toBe(classic);
    expect(r.styles).toBe(1);
    // nothing in the blocks: the document itself comes back
    const clean = { properties: { imageStyle: classic, blocks: [] } };
    expect(cleanStoredImageStyles(clean, { keepClassicStyle: true }).value).toBe(clean);
  });

  it('leaves values under other keys alone, even with the same names', () => {
    const doc = { properties: { style: { fill: 'solid' }, sizes: [4, 8] } };
    expect(cleanStoredImageStyles(doc).value).toBe(doc);
  });
});
