import { describe, expect, it } from 'vitest';

import { ArticleSection, IMAGE_CONFIG_SHAPE, IMAGE_LAYOUT_IDS, ImageConfig, ViewPosition } from '@okr/shared-models';

import { JOURNAL_PHOTOS_ID, JOURNAL_TEXT_ID, journalArticleParts, journalArticleResult, journalArticleValue, journalPhotoErrors, withJournalPhotoChange, withJournalPhotos, withJournalText, withSameBlocks } from './journal-article.util';

const LAYOUTS: (string | undefined)[] = [undefined, ...IMAGE_LAYOUT_IDS];
const SLIDER = 'slider';
const img = (label: string): ImageConfig => ({ ...IMAGE_CONFIG_SHAPE, label, url: '', altText: `alt ${label}` });

const deepFreeze = <T>(value: T): T => {
  if (typeof value === 'object' && value !== null) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
};

/** A journal article; `legacy` is a stored property that no editor knows. Frozen: no function may change its input. */
const article = (keys: string[], imageLayout?: string, htmlContent = '<p>Text</p>'): ArticleSection => deepFreeze({
  okey: 's', type: 'article', title: 'T', content: { htmlContent, position: ViewPosition.Top, colSize: 6 },
  properties: { images: keys.map(img), ...(imageLayout ? { imageLayout } : {}), legacy: 1 },
} as unknown as ArticleSection);
const textOf = (s: ArticleSection): unknown => s.properties.blocks?.[1];

describe('journal article', () => {
  const cases = [[], ['a'], ['a', 'b', 'c']].flatMap((keys) => LAYOUTS.map((layout) => article(keys, layout, '<p>Text</p>')));
  it.each([...cases, article(['a'], undefined, '')])('parts and back give the input', (s) =>
    expect(journalArticleResult(s, journalArticleParts(s))).toEqual(s));
  it('has always the photo part and the text part', () =>
    expect(journalArticleParts(article([])).properties.blocks?.map((b) => b.id)).toEqual([JOURNAL_PHOTOS_ID, JOURNAL_TEXT_ID]));
  it('one photo is an image, two are a gallery, with the same id', () => {
    const one = journalArticleParts(article(['a']));
    const two = withJournalPhotos(one, { ...one.properties, images: [img('a'), img('b')] });
    expect([one, two].map((s) => [s.properties.blocks?.[0].id, s.properties.blocks?.[0].type]))
      .toEqual([[JOURNAL_PHOTOS_ID, 'image'], [JOURNAL_PHOTOS_ID, 'gallery']]);
  });
  it('no photo keeps the part and the layout', () => {
    const s = journalArticleParts(article(['a', 'b'], SLIDER));
    const none = withJournalPhotos(s, { ...s.properties, images: [] });
    expect(none.properties.blocks?.[0].id).toBe(JOURNAL_PHOTOS_ID);
    expect(journalArticleResult(s, none).properties.imageLayout).toEqual(SLIDER);
  });
  it('returns the opened html when only a photo was added', () => {
    const html = '<p style="color: red; text-align: center">A</p>';
    const s = journalArticleParts(article(['a'], undefined, html));
    expect(journalArticleResult(s, withJournalPhotos(s, { ...s.properties, images: [img('a'), img('b')] })).content.htmlContent).toBe(html);
  });
});

describe('journal article: legacy and unusual sections', () => {
  const raw = (s: Record<string, unknown>): ArticleSection => deepFreeze({ okey: 's', type: 'article', title: 'T', ...s } as unknown as ArticleSection);

  it.each([
    ['a partial image style', raw({ content: { htmlContent: '<p>x</p>' }, properties: { images: [img('a')], imageStyle: { width: '50' } } })],
    ['no images', raw({ content: { htmlContent: '<p>x</p>' }, properties: { legacy: 1 } })],
    ['no properties', raw({ content: { htmlContent: '<p>x</p>' } })],
    ['no htmlContent', raw({ content: { position: ViewPosition.Top }, properties: { images: [img('a')] } })],
    ['no content', raw({ properties: { images: [] } })],
  ])('%s: parts and back give exactly the input', (_name, s) =>
    expect(journalArticleResult(s, journalArticleParts(s))).toStrictEqual({ ...s, properties: s.properties ?? {} }));

  it.each([undefined, ViewPosition.None, ViewPosition.Left, ViewPosition.Bottom])('a single photo is on top whatever position is stored (%s)', (position) => {
    const s = raw({ content: { htmlContent: '<p>x</p>', position }, properties: { images: [img('a')] } });
    expect(journalArticleParts(s).properties.blocks).toEqual([
      { id: JOURNAL_PHOTOS_ID, type: 'image', image: img('a') }, { id: JOURNAL_TEXT_ID, type: 'text', html: '<p>x</p>' },
    ]);
  });

  it('stored blocks are replaced by the parts of the fields, and are not in the result', () => {
    const s = raw({ content: { htmlContent: '<p>x</p>' }, properties: { images: [img('a')], blocks: [{ id: 'old', type: 'text', html: '<p>old</p>' }] } });
    const parts = journalArticleParts(s);
    expect(parts.properties.blocks?.map((b) => b.id)).toEqual([JOURNAL_PHOTOS_ID, JOURNAL_TEXT_ID]);
    for (const edited of [parts, s]) {
      const result = journalArticleResult(s, edited);
      expect(result.properties).toStrictEqual({ images: [img('a')] });
      expect(result.content.htmlContent).toBe('<p>x</p>');
    }
  });

  it.each([
    ['entries that are no block', [null, 'x', 3, { id: JOURNAL_TEXT_ID }]],
    ['no list', { id: JOURNAL_TEXT_ID }],
  ])('malformed stored blocks (%s) are ignored, not read', (_name, blocks) => {
    const s = raw({ content: { htmlContent: '<p>x</p>' }, properties: { images: [img('a')], blocks } });
    expect(journalArticleResult(s, s)).toStrictEqual({ ...s, properties: { images: [img('a')] } });
    expect(journalArticleResult(s, withJournalText(s, '<p>New</p>')).content.htmlContent).toBe('<p>New</p>');
  });
});

describe('journal article: editing', () => {
  const opened = article(['a', 'b'], SLIDER);
  const parts = deepFreeze(journalArticleParts(opened));

  it('a changed text changes the text part only, and comes back as htmlContent', () => {
    const edited = withJournalText(parts, '<p>New</p>');
    expect(edited).toEqual({ ...parts, properties: { ...parts.properties, blocks: [parts.properties.blocks?.[0], { id: JOURNAL_TEXT_ID, type: 'text', html: '<p>New</p>' }] } });
    expect(journalArticleResult(opened, edited)).toEqual({ ...opened, content: { ...opened.content, htmlContent: '<p>New</p>' } });
  });
  it('a text can be emptied', () => expect(journalArticleResult(opened, withJournalText(parts, '')).content.htmlContent).toBe(''));
  it('changed photos keep the text that was typed before', () => {
    const typed = withJournalText(parts, '<p>New</p>');
    const edited = withJournalPhotos(typed, { ...typed.properties, images: [img('a')] });
    expect(textOf(edited)).toEqual(textOf(typed));
    expect(journalArticleResult(opened, edited).content.htmlContent).toBe('<p>New</p>');
  });
  it('sets the three photo fields and no other property; an undefined one is removed', () => {
    const edited = withJournalPhotos(parts, { images: [img('c'), img('d')], imageLayout: undefined, imageStyle: { width: '50' }, legacy: 2 } as never);
    expect(journalArticleResult(opened, edited).properties).toStrictEqual({ images: [img('c'), img('d')], imageStyle: { width: '50' }, legacy: 1 });
    expect(edited.properties.blocks?.[0]).toEqual({ id: JOURNAL_PHOTOS_ID, type: 'gallery', images: [img('c'), img('d')], imageStyle: { width: '50' } });
  });
  it('nothing changed: the same object', () => {
    expect(withJournalText(parts, '<p>Text</p>')).toBe(parts);
    expect(withJournalPhotos(parts, { ...parts.properties })).toBe(parts);
  });
  it('the photo fields come from the properties, never from the block', () => {
    const [photo, text] = parts.properties.blocks ?? [];
    const edited = { ...parts, properties: { ...parts.properties, blocks: [{ ...photo, images: [img('z')], layout: 'row' }, text] } } as ArticleSection;
    expect(journalArticleResult(opened, edited)).toEqual(opened);
  });
  it('the title of the edited section is kept', () => expect(journalArticleResult(opened, { ...parts, title: 'New' }).title).toBe('New'));
});

describe('withJournalPhotoChange', () => {
  const opened = deepFreeze({ ...article(['a', 'b'], SLIDER), properties: { ...article(['a', 'b'], SLIDER).properties, imageStyle: { width: '50' } } } as unknown as ArticleSection);
  const parts = deepFreeze(journalArticleParts(opened));

  it('changed images keep the stored style and layout', () => {
    const { properties } = journalArticleResult(opened, withJournalPhotoChange(parts, { images: [img('c')] }));
    expect(properties).toStrictEqual({ ...opened.properties, images: [img('c')] });
  });
  it('images of an article without a stored style write none', () => {
    const plain = article(['a']);
    const { properties } = journalArticleResult(plain, withJournalPhotoChange(journalArticleParts(plain), { images: [img('a'), img('b')] }));
    expect(Object.keys(properties)).toEqual(Object.keys(plain.properties));
  });
  it('a display url never gets in', () => {
    const edited = withJournalPhotoChange(parts, { images: [{ ...img('a'), url: 'blob:1' }, { ...img('c'), url: 'data:x' }] });
    expect(JSON.stringify(edited)).not.toMatch(/blob:|data:/);
    expect(edited.properties.images?.map((i) => i.label)).toEqual(['a', 'c']);
  });
  it('a layout that is named as undefined is removed, style and images stay', () => {
    const { properties } = journalArticleResult(opened, withJournalPhotoChange(parts, { imageLayout: undefined }));
    expect('imageLayout' in properties).toBe(false);
    expect([properties.images, properties.imageStyle]).toEqual([opened.properties.images, { width: '50' }]);
  });
  it('the same photos are the same object', () => expect(withJournalPhotoChange(parts, { images: [img('a'), img('b')] })).toBe(parts));
});

describe('journalArticleValue', () => {
  it('nothing changed: the opened section itself, also with stored blocks or without properties', () => {
    const plain = article(['a']);
    const withBlocks = { ...plain, properties: { ...plain.properties, blocks: [] } };
    const bare = { okey: 's', type: 'article', title: 'T' } as unknown as ArticleSection;
    for (const opened of [plain, withBlocks, bare]) expect(journalArticleValue(opened, journalArticleParts(opened))).toBe(opened);
  });
  it('typed and typed back is the opened section', () => {
    const opened = article(['a']);
    const typed = withJournalText(journalArticleParts(opened), '<p>New</p>');
    expect(journalArticleValue(opened, typed).content.htmlContent).toBe('<p>New</p>');
    expect(journalArticleValue(opened, withJournalText(typed, '<p>Text</p>'))).toBe(opened);
  });
  it('a change leaves no blocks', () => {
    const opened = article(['a']);
    const value = journalArticleValue(opened, { ...journalArticleParts(opened), title: 'New' });
    expect([value.title, 'blocks' in value.properties]).toEqual(['New', false]);
  });
});

describe('journalPhotoErrors', () => {
  it('names the errors of the photos as those of the photo part, and no other', () =>
    expect(journalPhotoErrors({ title: ['t'], 'images[1].url': ['u'], imageLayout: ['l'], width: ['w'] })).toEqual({
      'blocks.journal-photos.images[1].url': ['u'], 'blocks.journal-photos.imageLayout': ['l'], 'blocks.journal-photos.width': ['w'],
    }));
});

describe('withSameBlocks', () => {
  it('keeps the block objects that are equal, so that they are not drawn again', () => {
    const before = journalArticleParts(article(['a']));
    const after = withSameBlocks(before, withJournalText(journalArticleParts(article(['a'])), '<p>New</p>'));
    expect(after.properties.blocks?.[0]).toBe(before.properties.blocks?.[0]);
    expect(textOf(after)).toEqual({ id: JOURNAL_TEXT_ID, type: 'text', html: '<p>New</p>' });
    expect(withSameBlocks(undefined, before)).toBe(before);
  });
});
