import { describe, expect, it } from 'vitest';

import { pickExtraPages, toPageContent } from './page-content.util';

describe('toPageContent', () => {
  const html = `<html><head><title>Verein A</title><style>.x{}</style><meta property="og:image" content="/og.png">
    <script type="application/ld+json">{"telephone":"+41 44 000 00 00"}</script><script>geheim()</script></head>
    <body><p>Präsidentin: <b>Anna Muster</b></p><a href="mailto:info@a.org?subject=x">Mail</a><a href="tel:+41441112233">Tel</a>
    <img src="img/logo.png" alt="Logo"><a href="/vorstand">Der Vorstand</a></body></html>`;
  const page = toPageContent(html, 'https://a.org/de/');

  it('keeps the visible text and drops scripts and styles', () => {
    expect(page.text).toContain('Präsidentin: Anna Muster');
    expect(page.text).toContain('Verein A');
    expect(page.text).not.toContain('geheim');
    expect(page.text).not.toContain('.x{}');
  });
  it('keeps mailto, tel, images and structured data', () => {
    expect(page.text).toContain('mailto:info@a.org]');
    expect(page.text).toContain('tel:+41441112233');
    expect(page.text).toContain('+41 44 000 00 00');
    expect(page.images).toEqual([{ url: 'https://a.org/og.png', alt: 'og:image' }, { url: 'https://a.org/de/img/logo.png', alt: 'Logo' }]);
  });
  it('names the title, the description and the raw structured data', () => {
    expect(page.title).toBe('Verein A');
    expect(page.jsonLd).toEqual(['{"telephone":"+41 44 000 00 00"}']);
    const other = toPageContent('<head><meta name="description" content=" Rudern  am See "></head><svg><title>Icon</title></svg><title>Echt</title>', 'https://a.org/');
    expect(other).toMatchObject({ title: 'Echt', description: 'Rudern am See', jsonLd: [] });
    expect(toPageContent('<p>x</p>', 'https://a.org/')).toMatchObject({ title: '', description: '' });
  });
  it('writes structured data that parses as compact JSON, so escapes match the text', () => {
    const escaped = toPageContent('<script type="application/ld+json">{"city":"Z\\u00fcrich", "a": 1}</script>', 'https://a.org/');
    expect(escaped.text).toContain('{"city":"Zürich","a":1}');
    expect(escaped.jsonLd[0]).toContain('\\u00fc');
    expect(toPageContent('<script type="application/ld+json">{kaputt</script>', 'https://a.org/').text).toContain('{kaputt');
  });
  it('survives very deep structured data', () => {
    const deep = '['.repeat(5000) + ']'.repeat(5000);
    expect(() => toPageContent(`<script type="application/ld+json">${deep}</script>`, 'https://a.org/')).not.toThrow();
  });
  it('survives very deep markup', () => {
    expect(toPageContent('<div>'.repeat(50_000) + 'tief', 'https://a.org/').text).toBe('tief');
  });
});

describe('pickExtraPages', () => {
  const page = (links: [string, string][]) => ({ url: 'https://www.a.org/', text: '', title: '', description: '', jsonLd: [], images: [], links: links.map(([url, text]) => ({ url, text })) });

  it('takes the pages about people and contacts on the same host', () => {
    expect(pickExtraPages(page([
      ['https://www.a.org/', 'Vorstand'], ['https://a.org/news', 'News'], ['https://a.org/kontakt#x', 'Kontakt'],
      ['https://a.org/kontakt', 'Kontakt'], ['https://b.org/vorstand', 'Vorstand'], ['https://a.org/vorstand.pdf', 'Vorstand'],
      ['https://a.org/p/7', 'Vorstand'], ['https://a.org/%C3%BCber-uns', 'Mehr'],
    ]), 5)).toEqual(['https://a.org/p/7', 'https://a.org/kontakt', 'https://a.org/%C3%BCber-uns']);
  });
  it('returns at most the given number', () => {
    expect(pickExtraPages(page(Array.from({ length: 9 }, (_, i) => [`https://a.org/team/${i}`, 'Team'])), 5)).toHaveLength(5);
  });
});

describe('toPageContent: hostile markup', () => {
  it('survives thousands of links inside each other', () => {
    const html = '<a href="/x">'.repeat(20_000) + 'Text';
    expect(toPageContent(html, 'https://a.org/').text).toContain('Text');
  });
});
