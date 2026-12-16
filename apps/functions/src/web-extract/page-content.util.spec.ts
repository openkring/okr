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
  it('survives very deep markup', () => {
    expect(toPageContent('<div>'.repeat(50_000) + 'tief', 'https://a.org/').text).toBe('tief');
  });
});

describe('pickExtraPages', () => {
  const page = (links: [string, string][]) => ({ url: 'https://www.a.org/', text: '', images: [], links: links.map(([url, text]) => ({ url, text })) });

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
