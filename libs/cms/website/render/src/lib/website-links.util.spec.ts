import { describe, expect, it } from 'vitest';
import { extractLinks, findReviewPages } from './website-links.util';

const PAGE = 'https://example.org/a/b';

describe('extractLinks', () => {
  it('skips mailto, tel, javascript, data and bare fragments', () => {
    const html = `<a href="mailto:a@b.ch">m</a><a href="tel:+41">t</a><a href="javascript:void(0)">j</a>
      <img src="data:image/png;base64,AAA"><a href="#top">top</a>`;
    expect(extractLinks(html, PAGE)).toEqual({ pages: [], assets: [], external: [] });
  });

  it('resolves relative, parent and protocol-relative urls and strips fragments', () => {
    const html = `<a href="../x#frag">x</a><a href="//cdn.example.com/lib.js">c</a><a href="/y">y</a>`;
    const r = extractLinks(html, PAGE);
    expect(r.pages).toEqual(['https://example.org/x', 'https://example.org/y']);
    expect(r.external).toEqual(['https://cdn.example.com/lib.js']);
  });

  it('reads srcset candidates, classifies assets and dedupes', () => {
    const html = `<img src="/i/a.png" srcset="/i/a-1x.png 1x, /i/a-2x.png 2x"><img src="/i/a.png">
      <link rel="stylesheet" href="/s.css"><a href="/s.css">again</a><a href="/doc.pdf">pdf</a>`;
    const r = extractLinks(html, PAGE);
    expect(r.assets).toEqual([
      'https://example.org/i/a.png',
      'https://example.org/i/a-1x.png',
      'https://example.org/i/a-2x.png',
      'https://example.org/s.css',
      'https://example.org/doc.pdf',
    ]);
    expect(r.pages).toEqual([]);
  });

  it('puts other hosts into external, even for src', () => {
    const r = extractLinks(`<a href="https://other.ch/p">o</a><img src='https://img.other.ch/a.jpg'>`, PAGE);
    expect(r.external).toEqual(['https://other.ch/p', 'https://img.other.ch/a.jpg']);
  });
});

describe('findReviewPages', () => {
  it('counts the apex and its www twin as the same site, both ways', () => {
    expect(findReviewPages(`<a href="https://x.ch/impressum">i</a>`, 'https://www.x.ch/').impressum).toBe('https://x.ch/impressum');
    expect(findReviewPages(`<a href="https://www.x.ch/impressum">i</a>`, 'https://x.ch/').impressum).toBe('https://www.x.ch/impressum');
    expect(findReviewPages(`<a href="https://other.ch/impressum">i</a>`, 'https://x.ch/').impressum).toBeNull();
  });

  it('finds a language-prefixed impressum by path', () => {
    const r = findReviewPages(`<a href="/en/impressum">Legal</a>`, PAGE);
    expect(r.impressum).toBe('https://example.org/en/impressum');
    expect(r.privacy).toBeNull();
    expect(r.styleguide).toBeNull();
  });

  it('finds privacy by link text on an unrelated path', () => {
    const r = findReviewPages(`<a href="/rechtliches"> <span>Datenschutz</span> </a>`, PAGE);
    expect(r.privacy).toBe('https://example.org/rechtliches');
  });

  it('matches terms by path and by text', () => {
    expect(findReviewPages(`<a href="/agb">x</a>`, PAGE).terms).toBe('https://example.org/agb');
    expect(findReviewPages(`<a href="/x">Nutzungsbedingungen</a>`, PAGE).terms).toBe('https://example.org/x');
  });

  it('ignores impressum links on another host', () => {
    const r = findReviewPages(`<a href="https://other.ch/impressum">Impressum</a>`, PAGE);
    expect(r.impressum).toBeNull();
  });

  it('does not split an imgix srcset on a comma inside a URL', () => {
    const html = '<img srcset="https://i.imgix.net/a.jpg?auto=format,compress&amp;w=400 400w, https://i.imgix.net/a.jpg?auto=format,compress&amp;w=800 800w">';
    expect(extractLinks(html, 'https://a.ch/').external).toEqual([
      'https://i.imgix.net/a.jpg?auto=format,compress&w=400',
      'https://i.imgix.net/a.jpg?auto=format,compress&w=800',
    ]);
  });

  it('ignores data-src and data-href', () => {
    const r = extractLinks('<img data-src="/lazy.png"><a data-href="/x">x</a>', 'https://a.ch/');
    expect(r).toEqual({ pages: [], assets: [], external: [] });
  });
});
