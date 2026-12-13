import { describe, expect, it } from 'vitest';
import { ARTICLE_SECTION_SHAPE, type ArticleBlock, type ArticleSection, type BeforeAfterBlock, type ImageConfig } from '@okr/shared-models';

import { articleBlockViews } from './article-block-view.util';
import { createBlock } from './article-editor.util';
import { isPictureMissing, shownBlockFields, withUpload } from './article-panel.util';
import { articleSectionValidations } from './article-section.validations';
import { mailBlockOf } from './mail-block-parts';

const image = (file: string): ImageConfig => ({ label: '', type: 1, url: file.trim() ? `tenant/scs/${file}` : file, actionUrl: '', altText: file, overlay: '' } as ImageConfig);
const block = (extra: Partial<BeforeAfterBlock> = {}): BeforeAfterBlock => ({ id: 'ba', type: 'before-after', before: image('a.jpg'), after: image('b.jpg'), ...extra });
const article = (blocks: unknown[]): ArticleSection =>
  ({ ...ARTICLE_SECTION_SHAPE, properties: { ...ARTICLE_SECTION_SHAPE.properties, blocks } } as unknown as ArticleSection);

describe('before/after block', () => {
  it('starts empty and lacks its pictures until both are there', () => {
    const fresh = createBlock('before-after', () => 'n');
    expect(fresh).toMatchObject({ id: 'n', type: 'before-after', before: { url: '' }, after: { url: '' } });
    expect(isPictureMissing(fresh)).toBe(true);
    expect(isPictureMissing(block({ after: image('') }))).toBe(true);
    expect(isPictureMissing(block())).toBe(false);
  });

  it('puts an upload into the side it was meant for', () => {
    const section = article([block()]);
    const after = withUpload(section, { kind: 'images', place: { blockId: 'ba', side: 'after' }, images: [image('n.jpg')] });
    expect((after.properties.blocks as BeforeAfterBlock[])[0]).toMatchObject({ before: { url: 'tenant/scs/a.jpg' }, after: { url: 'tenant/scs/n.jpg' } });
    const before = withUpload(section, { kind: 'images', place: { blockId: 'ba' }, images: [image('m.jpg')] });
    expect((before.properties.blocks as BeforeAfterBlock[])[0].before.url).toBe('tenant/scs/m.jpg');
  });

  it('is valid with both pictures, a known orientation, a start of 0..100 and short captions', () => {
    expect(articleSectionValidations(article([block({ orientation: 'vertical', start: 30, beforeLabel: 'Vorher' })])).getErrors()).toEqual({});
    const r = articleSectionValidations(article([block({ after: image(''), orientation: 'diagonal' as 'vertical', start: 120, afterLabel: 'x'.repeat(31) })]));
    for (const field of ['after.url', 'orientation', 'start', 'afterLabel']) expect(r.hasErrors(`blocks.ba.${field}`), field).toBe(true);
    expect(shownBlockFields(block())).toEqual(expect.arrayContaining(['before', 'after', 'orientation', 'start', 'beforeLabel', 'afterLabel']));
  });

  it('is drawn only with both pictures, with defaults for what is absent', () => {
    expect(articleBlockViews([block({ beforeLabel: ' Vorher ', start: 140 })])).toEqual([expect.objectContaining({
      type: 'before-after', orientation: 'horizontal', start: 100, beforeLabel: 'Vorher', afterLabel: '',
    })]);
    expect(articleBlockViews([block({ before: image(' ') })])).toEqual([]);
  });

  it('becomes a gallery of its two pictures in a mail', () => {
    const mail = mailBlockOf(block() as unknown as Record<string, unknown>, (html) => html, () => 'x') as ArticleBlock;
    expect(mail.type).toBe('gallery');
    expect(mail.type === 'gallery' && mail.images.map((i) => i.url)).toEqual(['tenant/scs/a.jpg', 'tenant/scs/b.jpg']);
  });
});
