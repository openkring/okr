import { describe, expect, it } from 'vitest';
import {
  GUEST_PAGES_MAX, GuestLinkContext, guestLinkRefused, guestLinkTarget, guestPageDepth, guestPageError, guestPageKey, guestPagePath, guestPagePaths,
  guestSectionLinks, rewriteGuestHtml, sameGuestLinks,
} from './journal-guest-link.util';

const ORIGINS = ['https://app.example.ch'];
const PAGE = '/private/abc/c-contentpage';
const pathOf = (address: string) => guestPagePath(address, ORIGINS);

describe('guestPagePath', () => {
  it.each([
    [PAGE, PAGE],
    [`  ${PAGE}  `, PAGE],
    [`https://app.example.ch${PAGE}?x=1#top`, PAGE],
    [`https://app.example.ch${PAGE}/`, PAGE],
    [`${PAGE}/`, PAGE],
    ['/private/abc', PAGE],
    ['/public/help/c-contentpage', '/public/help/c-contentpage'],
  ])('accepts %j', (address, path) => expect(pathOf(address)).toBe(path));

  it.each([
    'https://other.ch/private/abc/c-contentpage', '//other.ch/private/abc', `http://app.example.ch${PAGE}`,
    '/journal/abc', '/', '', 'abc', '/private', '/private/a%2Fb/c-contentpage', '/private/../x', '/private/..', '/private/.',
    '/private//c-contentpage', '/private/abc/c-contentpage/more', '/private/__abc__', '/private/a b', '/private/a\u0000b',
    'app.example.ch/private/abc', 'javascript:/private/abc', 'https:/app.example.ch/private/abc',
  ])('refuses %j', (address) => expect(pathOf(address)).toBeUndefined());

  // a URL parser and a naive string check read these differently
  it.each([
    `https://app.example.ch@other.ch${PAGE}`,
    `https://user:pw@app.example.ch${PAGE}`,
    `https://app.example.ch:8443${PAGE}`,
    `https://app.example.ch.other.ch${PAGE}`,
    `https://other.ch\\@app.example.ch${PAGE}`,
    `https://app.example.ch\\@other.ch${PAGE}`,
    '/\\other.ch/private/abc',
    '/private\\abc',
    'https://app.exa\tmple.ch/private/abc',
    '/private/a\nbc',
    '/private/a\rbc',
    '/\t/other.ch/private/abc',
    'https://app.example.ch/public/x/../../private/abc',
  ])('refuses the ambiguous address %j', (address) => expect(pathOf(address)).toBeUndefined());

  it.each(['/private/a;b=1/c-contentpage', '/private/a(b)/c-contentpage', '/private/(x)', '/private/abc/c;x', '/private/abc)'])(
    'refuses router syntax in %j', (address) => expect(pathOf(address)).toBeUndefined(),
  );

  it('takes a segment of at most 200 characters', () => {
    const long = 'a'.repeat(200);
    expect(pathOf(`/private/${long}/${long}`)).toBe(`/private/${long}/${long}`);
    expect(pathOf(`/private/${long}a`)).toBeUndefined();
    expect(pathOf(`/private/abc/${long}a`)).toBeUndefined();
  });

  it('knows no full address without origins, and survives a broken origin', () => {
    expect(guestPagePath(`https://app.example.ch${PAGE}`, [])).toBeUndefined();
    expect(guestPagePath(`https://app.example.ch${PAGE}`, ['nonsense', 'https://app.example.ch/'])).toBe(PAGE);
    expect(guestPagePath('https://[', ORIGINS)).toBeUndefined();
  });
});

describe('guestPageKey', () => {
  it('gives the page key of a valid path only', () => {
    expect(guestPageKey(PAGE)).toBe('abc');
    expect(guestPageKey('/public/help/c-contentpage')).toBe('help');
    expect(guestPageKey('/private/a%2Fb/c-contentpage')).toBeUndefined();
    expect(guestPageKey('/journal/abc')).toBeUndefined();
  });
});

describe('guestPagePaths', () => {
  it.each([undefined, null, 7, true, PAGE, {}, { length: 1, 0: PAGE }])('gives [] for %j', (value) => {
    expect(guestPagePaths(value)).toEqual([]);
  });
  it('skips what is not a valid path and normalises the rest', () => {
    const value = [null, 7, {}, [PAGE], Object.create(null), '', 'abc', `https://app.example.ch${PAGE}`, ' /private/abc?x=1 '];
    expect(guestPagePaths(value)).toEqual([PAGE]);
  });
  it('keeps the first of the same page', () => {
    expect(guestPagePaths([PAGE, '/public/abc/c-contentpage', '/private/def'])).toEqual([PAGE, '/private/def/c-contentpage']);
  });
  it('keeps at most 20', () => {
    const many = Array.from({ length: 25 }, (_, i) => `/private/p${i}/c-contentpage`);
    expect(GUEST_PAGES_MAX).toBe(20);
    expect(guestPagePaths(many)).toEqual(many.slice(0, 20));
  });
});

const GUEST = '/g/j1/CODE';
const CTX: GuestLinkContext = { guestPath: GUEST, pageKeys: ['abc'], appOrigins: ORIGINS };
const target = (href: string) => guestLinkTarget(href, CTX);

describe('guestLinkTarget', () => {
  it.each([
    PAGE, '/private/abc', '/public/abc/c-contentpage', `${PAGE}?x=1#top`, ` ${PAGE} `,
    `https://app.example.ch${PAGE}`, `http://app.example.ch${PAGE}`, `HTTPS://APP.example.ch${PAGE}`,
  ])('leads from %j to the listed page', (href) => expect(target(href)).toBe(`${GUEST}?page=abc`));

  it.each(['/private/def/c-contentpage', 'https://app.example.ch/private/def', 'http://app.example.ch/private/def'])(
    'gives nothing for the unlisted page %j', (href) => expect(target(href)).toBeUndefined(),
  );

  it.each(['/journal', '/journal/', '/journal/j1', '/journal/j1?x=1', 'https://app.example.ch/journal/j1', 'http://app.example.ch/journal'])(
    'leads from %j to the overview', (href) => expect(target(href)).toBe(GUEST),
  );

  it.each([
    '/journal/j2', '/journals', '/person/x', 'https://app.example.ch/person/x', 'http://app.example.ch/person/x', 'https://app.example.ch', 'https://app.example.ch/', '/',
    'news', '#top', '', '/g/j1/OTHER', '/g/j1/CODE?page=def', '//www.example.org/x', '/\\www.example.org',
    'https://user@app.example.ch/private/abc', 'https://www.example.org\\@app.example.ch',
  ])('gives nothing for %j', (href) => expect(target(href)).toBeUndefined());

  it.each(['https://www.example.org', 'http://www.example.org/a?b=1#c', 'https://app.example.ch.other.ch/private/abc', 'mailto:a@example.org', 'tel:+41441234567'])(
    'keeps the external address %j', (href) => expect(target(href)).toBe(href),
  );

  it.each(['javascript:alert(1)', ' JavaScript:alert(1)', 'java\nscript:alert(1)', 'data:text/html,x', 'vbscript:x', 'ftp://example.org', 'file:///etc', 'https:example.org'])(
    'gives nothing for %j', (href) => expect(target(href)).toBeUndefined(),
  );

  it.each(['https://app.example.ch.', 'http://app.example.ch:443', 'https://app.example.ch:8443', 'http://APP.example.ch.:80'])(
    'takes %j for the app itself', (origin) => {
      expect(target(`${origin}/person/p1`)).toBeUndefined();
      expect(target(`${origin}${PAGE}`)).toBe(`${GUEST}?page=abc`);
    },
  );

  it('compares the port of an own http address (development)', () => {
    const local = { ...CTX, appOrigins: ['http://localhost:4200', ...ORIGINS] };
    expect(guestLinkTarget(`http://localhost:4200${PAGE}`, local)).toBe(`${GUEST}?page=abc`);
    expect(guestLinkTarget('http://localhost:4200/person/p1', local)).toBeUndefined();
    expect(guestLinkTarget('http://localhost:8080/x', local)).toBe('http://localhost:8080/x');
  });

  it('keeps an address it has already turned into a guest link', () => {
    expect(target(`${GUEST}?page=abc`)).toBe(`${GUEST}?page=abc`);
    expect(target(GUEST)).toBe(GUEST);
  });
});

describe('rewriteGuestHtml', () => {
  const rewrite = (html: string) => rewriteGuestHtml(html, CTX);

  it('leads to the guest page of a listed page, in the same tab', () => {
    expect(rewrite(`<p>Zum <a href="${PAGE}" target="_blank" rel="x">Schiff</a></p>`)).toBe(`<p>Zum <a href="${GUEST}?page=abc">Schiff</a></p>`);
  });
  it('keeps the text and the formatting of an unlisted link', () => {
    expect(rewrite('<p>a <a href="/person/x">b <strong>c</strong></a> d</p>')).toBe('<p>a b <strong>c</strong> d</p>');
  });
  it('opens an external link in a new tab', () => {
    for (const url of ['https://www.example.org', 'http://www.example.org']) {
      expect(rewrite(`<a href="${url}">x</a>`)).toBe(`<a href="${url}" target="_blank" rel="noopener noreferrer">x</a>`);
    }
  });
  it('keeps mail and phone links, and drops one without an address or with a script', () => {
    expect(rewrite('<a href="mailto:a@example.org">x</a>')).toBe('<a href="mailto:a@example.org">x</a>');
    expect(rewrite('<a>x</a><a href="javascript:alert(1)">y</a>')).toBe('xy');
  });
  it('keeps html without links as it is', () => {
    expect(rewrite('')).toBe('');
    expect(rewrite('<p>a &amp; b</p>')).toBe('<p>a &amp; b</p>');
  });
});

describe('guestSectionLinks', () => {
  const LINK = `<a href="${PAGE}">x</a>`;
  const GUEST_LINK = `<a href="${GUEST}?page=abc">x</a>`;
  const DEAD = '<a href="/person/x">y</a>';
  const button = (url: string) => ({ type: 'button', cta: { label: 'Mehr', url } });

  it('rewrites the text of an article in every language, its button and its images', () => {
    const section = {
      title: 'T', content: { htmlContent: LINK + DEAD },
      properties: {
        contentI18n: { en: LINK, fr: DEAD }, cta: { label: 'Mehr', url: PAGE },
        images: [{ url: 'https://img.example.org/a.jpg', actionUrl: PAGE }, { url: 'https://img.example.org/b.jpg', actionUrl: '/person/x' }],
      },
    };
    const before = structuredClone(section);
    expect(guestSectionLinks(section, CTX)).toEqual({
      title: 'T', content: { htmlContent: `${GUEST_LINK}y` },
      properties: {
        contentI18n: { en: GUEST_LINK, fr: 'y' }, cta: { label: 'Mehr', url: `${GUEST}?page=abc` },
        images: [{ url: 'https://img.example.org/a.jpg', actionUrl: `${GUEST}?page=abc` }, { url: 'https://img.example.org/b.jpg', actionUrl: '' }],
      },
    });
    expect(section).toEqual(before);
  });

  it('works in the blocks inside columns and removes a button without a target', () => {
    const section = { properties: { blocks: [
      { type: 'columns', columns: [{ size: 6, blocks: [{ type: 'text', html: LINK, htmlI18n: { en: DEAD } }, button('/person/x')] }, { size: 6, blocks: [button(PAGE)] }] },
      button('https://www.example.org'), button('javascript:alert(1)'),
    ] } };
    expect(guestSectionLinks(section, CTX)).toEqual({ properties: { blocks: [
      { type: 'columns', columns: [{ size: 6, blocks: [{ type: 'text', html: GUEST_LINK, htmlI18n: { en: 'y' } }] }, { size: 6, blocks: [button(`${GUEST}?page=abc`)] }] },
      button('https://www.example.org'),
    ] } });
  });

  it('gives the images of blocks, columns, galleries and albums a guest target or none', () => {
    const image = (actionUrl: string) => ({ url: 'https://img.example.org/a.jpg', actionUrl });
    const blocks = (page: string, dead: string, web: string) => [
      { type: 'image', image: image(page), imageStyle: { action: 4 } }, { type: 'image', image: image(dead) },
      { type: 'columns', columns: [{ size: 12, blocks: [{ type: 'image', image: image(dead) }, { type: 'images', images: [image(page), image(web)] }] }] },
    ];
    const WEB = 'https://www.example.org';
    expect(guestSectionLinks({ properties: { blocks: blocks(PAGE, '/person/x', WEB) } }, CTX)).toEqual({ properties: { blocks: blocks(`${GUEST}?page=abc`, '', WEB) } });
    expect(guestSectionLinks({ type: 'album', properties: { images: [image('/journal'), image('/person/x'), image('')] } }, CTX))
      .toEqual({ type: 'album', properties: { images: [image(GUEST), image(''), image('')] } });
  });

  it('removes the buttons of a hero and the button of an article that lead nowhere', () => {
    const section = { properties: { ctas: [{ label: 'a', url: '/person/x' }, { label: 'b', url: '/journal' }], cta: { label: 'c', url: 'news' } } };
    expect(guestSectionLinks(section, CTX)).toEqual({ properties: { ctas: [{ label: 'b', url: GUEST }] } });
  });

  it.each([
    ['[a](http://www.example.org)', 'a'],
    ['[a](HTTPS://www.example.org)', 'a'],
    ['[a](https://www.example.org)', '[a](https://www.example.org)'],
    ['[a](mailto:a@example.org)', '[a](mailto:a@example.org)'],
    ['[a](tel:+41441234567)', '[a](tel:+41441234567)'],
    [`[a](${PAGE})`, `[a](${GUEST}?page=abc)`],
  ])('keeps in a fact only the links that the hero draws: %s', (value, sent) => {
    const facts = [{ icon: '', label: 'x', value }];
    expect(guestSectionLinks({ properties: { facts } }, CTX)).toEqual({ properties: { facts: [{ icon: '', label: 'x', value: sent }] } });
  });

  it('keeps only the text of a dead link in the facts of a hero', () => {
    const fact = (value: string) => ({ label: 'L', value });
    const section = { properties: { facts: [{ ...fact(`[Schiff](${PAGE}) und [Person](/person/x)`), valueI18n: { en: '[Ship](/person/x)' } }, fact('[[a](/person/x)](/person/y)')] } };
    expect(guestSectionLinks(section, CTX)).toEqual({ properties: { facts: [
      { ...fact(`[Schiff](${GUEST}?page=abc) und Person`), valueI18n: { en: 'Ship' } }, fact('a'),
    ] } });
  });
});

describe('guestPageError', () => {
  it.each([
    [{ code: 'functions/permission-denied', message: 'page' }, 'gone'],
    [{ code: 'permission-denied', message: 'page' }, 'gone'],
    [{ code: 'functions/invalid-argument', message: 'pageKey' }, 'gone'],
    [{ code: 'functions/unavailable', message: 'page' }, 'failed'],
    [{ code: 'functions/internal', message: 'internal' }, 'failed'],
    [{ code: 'functions/permission-denied', message: 'link-revoked' }, 'failed'],
    [{ code: 'functions/deadline-exceeded', message: 'page' }, 'failed'],
    [new Error('Failed to fetch'), 'failed'],
    [undefined, 'failed'], [null, 'failed'], ['page', 'failed'],
  ])('%j is %s', (error, expected) => expect(guestPageError(error)).toBe(expected));
});

describe('guestLinkRefused', () => {
  it('is true for a refused link or journal only', () => {
    expect(guestLinkRefused({ code: 'functions/permission-denied', message: 'link-revoked' })).toBe(true);
    expect(guestLinkRefused({ code: 'functions/permission-denied', message: 'link-expired' })).toBe(true);
    expect(guestLinkRefused({ code: 'functions/not-found', message: 'journal' })).toBe(true);
    expect(guestLinkRefused({ code: 'functions/permission-denied', message: 'page' })).toBe(false);
    expect(guestLinkRefused({ code: 'functions/unavailable', message: 'page' })).toBe(false);
    expect(guestLinkRefused(undefined)).toBe(false);
  });
});

describe('guestPageDepth', () => {
  const page = (key: string) => `${GUEST}?page=${key}`;

  it('counts the steps since the overview', () => {
    expect(guestPageDepth(GUEST, undefined, page('a'))).toBe(1);
    expect(guestPageDepth(`${GUEST}?mute=1`, undefined, page('a'))).toBe(1);
    expect(guestPageDepth(page('a'), 1, page('b'))).toBe(2);
  });
  it('is unknown after a direct call of a page, from elsewhere and for the overview', () => {
    expect(guestPageDepth(page('a'), undefined, page('b'))).toBeUndefined();
    expect(guestPageDepth('/', undefined, page('a'))).toBeUndefined();
    expect(guestPageDepth('/g/j2/CODE', undefined, page('a'))).toBeUndefined();
    expect(guestPageDepth(page('a'), 1, GUEST)).toBeUndefined();
    expect(guestPageDepth('/private/a', undefined, '/private/a?page=b')).toBeUndefined();
  });
  it('counts the album like a page', () => {
    const album = `${GUEST}?show=album`;
    expect(guestPageDepth(GUEST, undefined, album)).toBe(1);
    expect(guestPageDepth(album, 1, page('a'))).toBe(2);
    expect(guestPageDepth(page('a'), 1, album)).toBe(2);
    expect(guestPageDepth(album, undefined, page('a'))).toBeUndefined();
    expect(guestPageDepth(album, 1, GUEST)).toBeUndefined();
    expect(guestPageDepth(GUEST, undefined, `${GUEST}?show=other`)).toBeUndefined();
  });
  it('counts a footprint like a page, also ‹ › from one to the next', () => {
    const footprint = (key: string) => `${GUEST}?footprint=${key}`;
    expect(guestPageDepth(GUEST, undefined, footprint('a'))).toBe(1);
    expect(guestPageDepth(footprint('a'), 1, footprint('b'))).toBe(2);
    expect(guestPageDepth(footprint('a'), 1, page('b'))).toBe(2);
    expect(guestPageDepth(footprint('a'), undefined, footprint('b'))).toBeUndefined();
    expect(guestPageDepth(footprint('a'), 1, GUEST)).toBeUndefined();
  });
});

describe('sameGuestLinks', () => {
  it('compares by value', () => {
    expect(sameGuestLinks(CTX, structuredClone(CTX))).toBe(true);
    expect(sameGuestLinks(CTX, { ...CTX, pageKeys: ['abc', 'def'] })).toBe(false);
    expect(sameGuestLinks(CTX, { ...CTX, guestPath: '/g/j1/X' })).toBe(false);
    expect(sameGuestLinks(CTX, { ...CTX, appOrigins: [] })).toBe(false);
  });
});
