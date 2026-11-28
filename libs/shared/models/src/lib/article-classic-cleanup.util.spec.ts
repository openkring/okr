import { describe, expect, it } from 'vitest';

import { stripClassicArticleFields } from './article-classic-cleanup.util';
import { EDITOR_CONFIG_SHAPE } from './section.shapes';

const BLOCKS = [{ id: 'a', type: 'text', html: '<p>Hallo</p>' }];
const CLASSIC = {
  images: [{ url: 'a.jpg' }], imageStyle: { height: '200px' }, imageLayout: 'slider', slideshow: { effect: 'fade' },
  cta: { label: 'Mehr' }, contentI18n: { en: '<p>Hello</p>' },
};
const HEADER = { title: 'T', titleI18n: { en: 'T' }, excerptI18n: { en: 'E' }, datePublished: '20261124', emphasis: 'none', background: '#fff' };

describe('stripClassicArticleFields', () => {
  it('removes the classic properties and empties the content of an article with blocks', () => {
    const doc = { type: 'article', name: 'n', content: { htmlContent: '<p>Hallo</p>', colSize: 6, position: 1 }, properties: { blocks: BLOCKS, cover: { url: 'c.jpg' }, ...CLASSIC, ...HEADER } };
    const r = stripClassicArticleFields(doc);
    expect(r.value).toEqual({ type: 'article', name: 'n', content: EDITOR_CONFIG_SHAPE, properties: { blocks: BLOCKS, cover: { url: 'c.jpg' }, ...HEADER } });
    expect(r.removed).toEqual(['content', 'properties.images', 'properties.imageStyle', 'properties.imageLayout', 'properties.slideshow', 'properties.cta', 'properties.contentI18n']);
  });

  it('keeps the blocks list itself (same object) so a later step can clean it', () => {
    const doc = { type: 'article', content: { htmlContent: 'x', colSize: 4, position: 0 }, properties: { blocks: BLOCKS, images: [] } };
    expect((stripClassicArticleFields(doc).value as typeof doc).properties.blocks).toBe(BLOCKS);
  });

  it('does not change the input', () => {
    const doc = { type: 'article', content: { htmlContent: 'x', colSize: 4, position: 0 }, properties: { blocks: BLOCKS, ...CLASSIC } };
    stripClassicArticleFields(doc);
    expect(doc.properties.images).toEqual(CLASSIC.images);
    expect(doc.content.htmlContent).toBe('x');
  });

  it('returns the same object when there is nothing left (a second run)', () => {
    const doc = { type: 'article', content: { ...EDITOR_CONFIG_SHAPE }, properties: { blocks: BLOCKS, ...HEADER } };
    const r = stripClassicArticleFields(doc);
    expect(r.value).toBe(doc);
    expect(r.removed).toEqual([]);
  });

  it('empties a content that holds more than the default', () => {
    const doc = { type: 'article', content: { ...EDITOR_CONFIG_SHAPE, extra: 1 }, properties: { blocks: [] } };
    expect(stripClassicArticleFields(doc).removed).toEqual(['content']);
  });

  it('leaves a document without content as it is in that respect', () => {
    const doc = { type: 'article', properties: { blocks: [], cta: { label: 'x' } } };
    expect(stripClassicArticleFields(doc).value).toEqual({ type: 'article', properties: { blocks: [] } });
  });

  it('leaves articles without blocks, travel-journal articles and other section types alone', () => {
    const classic = { type: 'article', content: { htmlContent: 'x', colSize: 4, position: 0 }, properties: CLASSIC };
    expect(stripClassicArticleFields(classic).value).toBe(classic);
    const journal = { type: 'article', journalKey: 'j1', content: { htmlContent: 'x', colSize: 4, position: 0 }, properties: { blocks: BLOCKS, ...CLASSIC } };
    expect(stripClassicArticleFields(journal).value).toBe(journal);
    const album = { type: 'album', content: { htmlContent: 'x', colSize: 4, position: 0 }, properties: { blocks: BLOCKS, images: [] } };
    expect(stripClassicArticleFields(album).value).toBe(album);
    const broken = { type: 'article', properties: { blocks: 'no list', images: [] } };
    expect(stripClassicArticleFields(broken).value).toBe(broken);
    expect(stripClassicArticleFields(undefined).value).toBeUndefined();
  });
});
