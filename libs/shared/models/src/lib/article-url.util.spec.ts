import { describe, expect, it } from 'vitest';

import type { ArticleSection } from './section.model';
import type { WebsiteModel } from './website.model';
import { articleSlug, newsArticleUrl } from './article-url.util';

const article = (properties: object = {}, rest: object = {}) => Object.freeze({
  okey: 'a1', type: 'article', state: 'published', name: 'news1', title: '', subTitle: '', index: '', roleNeeded: 'public', isArchived: false, tenants: ['scs'],
  content: { htmlContent: '<p>alt</p>', colSize: 4, position: 0 }, properties: { images: [], ...properties }, ...rest,
}) as unknown as ArticleSection;

describe('articleSlug', () => {
  it.each([
    [{ name: '20260730news_coupedelajeunesse', okey: 'qwia9mb' }, '20260730news_coupedelajeunesse'],
    [{ name: '  a  ', okey: 'b' }, 'a'],
    [{ name: '', okey: '645sg5sabenrlhc0t1us' }, '645sg5sabenrlhc0t1us'],
    [{ name: '   ', okey: 'abc' }, 'abc'],
    [{ okey: 'abc' }, 'abc'],
    [{ name: 5, okey: 'abc' }, 'abc'],
  ])('%j → %s (the rule of publicApi)', (doc, slug) => expect(articleSlug(doc as { name: string; okey: string })).toBe(slug));
});

describe('newsArticleUrl', () => {
  const site = { okey: 'scs', domain: 'https://seeclub.org' };
  const url = (rest: object = {}, s: unknown = site) => newsArticleUrl(s as Pick<WebsiteModel, 'okey' | 'domain'>, article({}, rest));

  it('is the page of a public article', () => {
    expect(url()).toBe('https://seeclub.org/news-artikel?slug=news1');
    expect(url({ roleNeeded: 'none' })).toBe('https://seeclub.org/news-artikel?slug=news1');
    expect(url({ name: 'ä b&c?' })).toBe('https://seeclub.org/news-artikel?slug=%C3%A4%20b%26c%3F');
    expect(url({ name: '' })).toBe('https://seeclub.org/news-artikel?slug=a1');
    expect(url({ tenants: ['p13', 'scs'] })).toBe('https://seeclub.org/news-artikel?slug=news1');
    expect(url({ tenants: ['la21staefa'] }, { okey: 'la21staefa', domain: ' https://la21staefa.ch// ' })).toBe('https://la21staefa.ch/news-artikel?slug=news1');
  });

  it.each([
    { state: 'draft' }, { state: undefined }, { isArchived: true }, { roleNeeded: 'registered' }, { roleNeeded: '' }, { roleNeeded: undefined }, { roleNeeded: 'anonymous' },
    { type: 'hero' }, { name: '', okey: '' }, { name: '\ud800' }, { tenants: ['p13'] }, { tenants: ['system'] }, { tenants: [] }, { tenants: undefined }, { tenants: 'scs' },
  ])('there is none for %j', (rest) => expect(url(rest)).toBeUndefined());

  it.each([undefined, null, {}, { okey: 'p13', domain: 'https://p13.ch' }, { okey: 'scs' }, { okey: 'scs', domain: '' }, { okey: 'scs', domain: 'http://seeclub.org' }, { okey: 'scs', domain: 'seeclub.org' }, { okey: 'scs', domain: 5 }, { okey: 'scs', domain: 'https://' }])(
    'there is none on the site %j', (s) => expect(newsArticleUrl(s as unknown as WebsiteModel, article())).toBeUndefined());

  it('never throws without an article', () => expect(newsArticleUrl(site, undefined as unknown as ArticleSection)).toBeUndefined());
});
