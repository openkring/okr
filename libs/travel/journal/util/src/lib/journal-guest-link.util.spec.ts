import { describe, expect, it } from 'vitest';
import { GUEST_PAGES_MAX, guestPageKey, guestPagePath, guestPagePaths } from './journal-guest-link.util';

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
