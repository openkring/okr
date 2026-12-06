import { describe, expect, it } from 'vitest';
import type { PageModel } from '@okr/shared-models';

import { linkedNoteText, linkedPageNames, sectionKeyForms } from './linked-section.util';

function page(okey: string, name: string, over: Partial<PageModel> = {}): PageModel {
  return { okey, name, title: '', tenants: ['scs'], isArchived: false, ...over } as PageModel;
}

const TEMPLATE = 'Auch auf {pages} verlinkt.';
const MORE = 'und {n} weiteren';

describe('sectionKeyForms', () => {
  it('returns the key alone when it has no tenant id', () => {
    expect(sectionKeyForms('news', 'scs')).toEqual(['news']);
  });

  it('matches the templated key', () => {
    expect(sectionKeyForms('news_scs', 'scs')).toEqual(['news_scs', 'news_@TID@']);
  });
});

describe('linkedPageNames', () => {
  it('excludes the page it was opened from', () => {
    expect(linkedPageNames([page('a', 'Start'), page('b', 'News')], 'a', 'scs')).toEqual(['News']);
  });

  it('without a page key a single page gives no names', () => {
    expect(linkedPageNames([page('a', 'Start')], undefined, 'scs')).toEqual([]);
  });

  it('without a page key two pages give both names', () => {
    expect(linkedPageNames([page('b', 'News'), page('a', 'Start')], undefined, 'scs')).toEqual(['News', 'Start']);
  });

  it('filters other tenants and archived pages', () => {
    const pages = [page('a', 'Start'), page('b', 'Other', { tenants: ['kring'] }), page('c', 'Old', { isArchived: true }), page('d', 'News')];
    expect(linkedPageNames(pages, 'a', 'scs')).toEqual(['News']);
  });

  it('falls back to the title, then the key, and de-duplicates', () => {
    const pages = [page('a', '', { title: 'Titel' }), page('b', ''), page('c', 'Titel'), page('d', 'x')];
    expect(linkedPageNames(pages, 'd', 'scs')).toEqual(['b', 'Titel']);
  });
});

describe('linkedNoteText', () => {
  it('is empty without names', () => {
    expect(linkedNoteText([], TEMPLATE, MORE)).toBe('');
  });

  it('lists up to three names', () => {
    expect(linkedNoteText(['A', 'B'], TEMPLATE, MORE)).toBe('Auch auf A, B verlinkt.');
  });

  it('three names then «und 2 weiteren»', () => {
    expect(linkedNoteText(['A', 'B', 'C', 'D', 'E'], TEMPLATE, MORE)).toBe('Auch auf A, B, C und 2 weiteren verlinkt.');
  });
});
