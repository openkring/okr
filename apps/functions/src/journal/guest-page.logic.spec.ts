import { describe, expect, it } from 'vitest';

import { albumPageKeys, guestImageUrl, guestLink, guestPageImage, guestPageSections, guestSectionOutline, isGuestPage } from './guest-page.logic';

type Data = Record<string, unknown>;
const page = (extra: Data = {}): Data => ({ state: 'published', tenants: ['t1'], type: 'content', sections: ['s1'], isPrivate: false, isArchived: false, ...extra });
const section = (extra: Data = {}): Data => ({
  type: 'article', state: 'published', tenants: ['t1'], isArchived: false, title: 'Eis', subTitle: '', color: 0, colSize: '12', content: { htmlContent: '<p>x</p>' }, properties: {}, ...extra,
});
const clean = (html: string) => `clean(${html})`;
/** The answer for one section `s1`. */
const one = (extra: Data) => guestPageSections(page(), [{ id: 's1', data: section(extra) }], 't1', clean)[0];
const image = (extra: Data = {}): Data => ({ label: 'Eis', type: 0, url: 'tenant/t1/section/s1/eis.jpg', actionUrl: '', altText: 'Eisberg', overlay: '', documentKey: 'doc1', credit: 'x', ...extra });
const SHOWN = 'https://bkaiser.imgix.net/tenant/t1/section/s1/eis.jpg?auto=format&fit=max&w=1600';

describe('isGuestPage', () => {
  it.each<[string, Data | undefined, boolean]>([
    ['published', page(), true],
    ['private', page({ isPrivate: true }), true],
    ['draft', page({ state: 'draft' }), false],
    ['without a state', page({ state: undefined }), false],
    ['archived', page({ isArchived: true }), false],
    ['of another tenant', page({ tenants: ['t2'] }), false],
    ['without tenants', page({ tenants: 't1' }), false],
    ['missing', undefined, false],
    ['a footprint', page({ type: 'footprint' }), false],
  ])('%s', (_name, data, expected) => {
    expect(isGuestPage(data, 't1')).toBe(expected);
  });

  it('refuses everything without a tenant', () => {
    expect(isGuestPage(page({ tenants: [''] }), '')).toBe(false);
  });
});

describe('guestPageSections: which sections', () => {
  it('keeps the order of the page and skips keys that do not exist', () => {
    const docs = ['a', 'b', 'c'].map((id) => ({ id, data: section() }));
    expect(guestPageSections(page({ sections: ['c', 'gone', 'a'] }), docs, 't1', clean).map((s) => s.key)).toEqual(['c', 'a']);
    expect(guestPageSections(page({ sections: 'c' }), docs, 't1', clean)).toEqual([]);
  });

  it.each([undefined, 'none', 'public', 'registered'])('sends role %s', (roleNeeded) => {
    expect(one({ roleNeeded })).toBeDefined();
  });

  it.each(['privileged', 'admin', 'contentAdmin', 'anonymous', 'nonsense', '', 7])('holds back role %s', (roleNeeded) => {
    expect(one({ roleNeeded })).toBeUndefined();
  });

  it.each<[string, Data]>([
    ['archived', { isArchived: true }], ['a draft', { state: 'draft' }], ['of another tenant', { tenants: ['t2'] }],
    ['people', { type: 'people' }], ['calendar', { type: 'calendar' }], ['an inherited name', { type: 'constructor' }],
    ['of a journal', { journalKey: 'j9' }],
  ])('holds back a section that is %s', (_name, extra) => {
    expect(one(extra)).toBeUndefined();
  });
});

describe('guestSectionOutline', () => {
  it.each<[string, Data, boolean]>([
    ['an article', {}, true], ['a draft', { state: 'draft' }, false], ['people', { type: 'people' }, false], ['role admin', { roleNeeded: 'admin' }, false],
    ['an album without images', { type: 'album' }, false], ['a map without a position', { type: 'map' }, false], ['an article without text', { content: {} }, true],
  ])('%s: the same answer as guestPageSections', (_name, extra, expected) => {
    expect(guestSectionOutline(section(extra), 't1') !== undefined).toBe(expected);
    expect(one(extra) !== undefined).toBe(expected);
  });
});

describe('guestPageSections: links into the app', () => {
  const button = (url: string) => ({ properties: { blocks: [{ id: '1', type: 'button', cta: { label: 'x', url, style: 'primary' } }] } });
  const urlOf = (url: string, appUrl?: string) => {
    const [sent] = guestPageSections(page(), [{ id: 's1', data: section(button(url)) }], 't1', clean, appUrl);
    return (sent.properties['blocks'] as { cta: { url: string } }[])[0]?.cta.url;
  };

  it('full addresses count as internal paths once the app is known', () => {
    expect(urlOf('https://app.example/private/abc/m', 'https://app.example')).toBe('/private/abc/m');
    expect(urlOf('https://app.example/person/p1', 'https://app.example')).toBeUndefined();
    expect(urlOf('https://app.example/person/p1')).toBe('https://app.example/person/p1');
  });

  it('in facts and on images too', () => {
    const [sent] = guestPageSections(page(), [{ id: 's1', data: section({
      type: 'hero', properties: { hero: image({ actionUrl: 'https://app.example/person/p1' }), facts: [{ label: 'a', value: '[Anna](https://app.example/person/p1), [Eis](https://app.example/private/abc/m)' }] },
    }) }], 't1', clean, 'https://app.example');
    expect(sent.properties).toMatchObject({ hero: { actionUrl: '' }, facts: [{ value: 'Anna, [Eis](/private/abc/m)' }] });
  });
});

describe('guestPageSections: inline links', () => {
  const value = (v: string) => (one({ type: 'hero', properties: { facts: [{ label: 'a', value: v }] } }).properties['facts'] as { value: string }[])[0].value;

  it.each([
    ['[[a](/person/p1)](/person/p2)', 'a'],
    ['[[[a](/person/p1)](/person/p2)](/person/p3)', 'a'],
    ['[[a](/person/p1)](https://example.org)', '[a](https://example.org)'],
    ['[a](http://example.org)', '[a](http://example.org)'],
    ['a [b] (c)', 'a [b] (c)'],
    // the app's own pattern (`formatInline`) takes these as links, too
    ['[a[](/person/p1)', 'a['],
    [`[a](/person/p1?${'x'.repeat(3000)})`, 'a'],
    ['[a]\uE000(/person/p1)', 'a'],
    ['[a](/person/p1 )', '[a](/person/p1 )'],
  ])('%s', (stored, sent) => {
    expect(value(stored)).toBe(sent);
  });

  it('leaves no link in a text that is far too long', () => {
    expect(value(`${'['.repeat(300_000)}[a](/person/p1)`)).not.toContain('](');
  });

  const FILL = 'x'.repeat(5000);
  it.each([
    [' [Anna](/person/p1) b', ' Anna b'],
    [' [[a](/person/p1)](/person/p2)', ' a'],
    [' [a](https://example.org)', ' a'],
    [' [a](/person/p1 )', ' [a] (/person/p1 )'],
    [' [q][](x)(/person/p1)', ' [q][] (x)(/person/p1)'],
    [' [q]() [a] (b)', ' [q] () [a] (b)'],
  ])('keeps the labels only in a text that is too long: %s', (stored, sent) => {
    expect(value(FILL + stored)).toBe(FILL + sent);
  });

  it.each(['](', '[a](', '[a](b', '[', '[a](b)'])('takes no time for a long text of %s', (part) => {
    const before = Date.now();
    value(part.repeat(300_000));
    expect(Date.now() - before).toBeLessThan(1000);
  });

  it('leaves no link in a text that is nested without end', () => {
    expect(value(`${'['.repeat(500)}a${'](/person/p1)'.repeat(500)}`)).toBe('a');
  });
});

describe('guestPageSections: which fields', () => {
  it('sends the listed fields only', () => {
    const sent = one({
      notes: 'intern', tags: 'x', roleNeeded: 'registered', name: 'n', index: 'i', authorKey: 'p1', intro: 'Hallo', introPosition: 'above',
      content: { htmlContent: '<p>x</p>', colSize: 6, position: 3, secret: 1 }, properties: { secret: 1, i18nMeta: {}, emphasis: 'banner', titleI18n: { en: 'Ice', bad: 3 } },
    });
    expect(sent).toEqual({
      key: 's1', type: 'article', title: 'Eis', subTitle: '', intro: 'Hallo', introPosition: 'above', color: 0, colSize: '12',
      content: { htmlContent: 'clean(<p>x</p>)', colSize: 6, position: 3 }, properties: { titleI18n: { en: 'Ice' }, emphasis: 'banner', images: [] },
    });
  });

  it('survives broken values', () => {
    expect(one({ title: 5, subTitle: null, color: {}, colSize: 3, content: 'x', properties: 'x', introPosition: 'x' })).toEqual({
      key: 's1', type: 'article', title: '', subTitle: '', intro: '', introPosition: 'below', color: '', colSize: '', content: { htmlContent: '' }, properties: { images: [] },
    });
  });

  it('album: the listed images only, never the folder', () => {
    const sent = one({ type: 'album', properties: { folder: 'f1', albumStyle: 'grid', effect: 1, showPdfs: true, images: [image(), image({ type: 4 }), image({ url: 'avatar:person.p1' })] } });
    expect(sent.properties).toEqual({ albumStyle: 'grid', effect: 1, images: [{ label: 'Eis', type: 0, url: SHOWN, actionUrl: '', altText: 'Eisberg', overlay: '' }] });
    expect(one({ type: 'album', properties: { folder: 'f1' } })).toBeUndefined();
    expect(one({ type: 'album', properties: { folder: 'f1', images: [image({ url: 'avatar:person.p1' })] } })).toBeUndefined();
  });

  it('map: a fixed position without places or the visitor\'s own', () => {
    const map = { centerLatitude: -64.8, centerLongitude: -62.9, zoom: 6, layer: 'world', useCurrentLocationAsCenter: false };
    expect(one({ type: 'map', properties: { ...map, locationKeys: ['l1'], showLocateButton: true, pinFields: ['notes'], centerLocationKey: 'l1' } }).properties).toEqual(map);
    for (const bad of [{ centerLatitude: undefined }, { centerLatitude: 0, centerLongitude: 0 }, { centerLatitude: 91 }, { centerLongitude: '7' }, { useCurrentLocationAsCenter: true }]) {
      expect(one({ type: 'map', properties: { ...map, ...bad } })).toBeUndefined();
    }
  });

  it('hero: images, buttons and facts, without the key of a place', () => {
    const { properties } = one({
      type: 'hero', properties: {
        hero: image(), logo: image({ url: 'icon:x' }), chips: ['a', 3], imageStyle: { width: '100%', secret: 1 }, variant: 'zoom', zoom: { locationKey: 'l1', latitude: 1, longitude: 2, label: 'X' },
        ctas: [{ label: 'Mehr', url: '/private/abc/c-contentpage', style: 'primary', x: 1 }, { label: 'Weg', url: 'javascript:alert(1)', style: 'primary' }],
        facts: [{ label: 'Wer', value: '[Anna](/person/p1) und [Eis](https://example.org)', emphasis: true, x: 1 }],
        overlay: { title: true, label: 'Tag', color: 'url(//x)', x: 1 },
      },
    });
    expect(properties).toEqual({
      hero: expect.objectContaining({ url: SHOWN }), chips: ['a'], imageStyle: { width: '100%' }, variant: 'zoom', zoom: { latitude: 1, longitude: 2, label: 'X' },
      ctas: [{ label: 'Mehr', url: '/private/abc/c-contentpage', style: 'primary' }],
      facts: [{ label: 'Wer', value: 'Anna und [Eis](https://example.org)', emphasis: true }],
      overlay: { title: true, label: 'Tag' },
    });
  });

  it('article blocks: every html is cleaned, in columns and in all languages; stale old fields stay back', () => {
    const { content, properties } = one({
      content: { htmlContent: '<p>alt</p>' },
      properties: {
        images: [image()], cta: { label: 'alt', url: 'https://example.org', style: 'primary' }, contentI18n: { en: 'old' }, cover: image(),
        blocks: [
          { id: '1', type: 'text', html: 'a', htmlI18n: { en: 'b' }, secret: 1 },
          { id: '2', type: 'columns', columns: [{ size: 6, blocks: [{ id: '3', type: 'text', html: 'c' }, { id: '4', type: 'columns', columns: [] }] }, { size: 6, blocks: [{ id: '5', type: 'image', image: image({ actionUrl: '/person/p1' }) }] }] },
          { id: '6', type: 'callout', html: 'd', tone: 'primary' },
          { id: '7', type: 'gallery', images: [image()], layout: 'grid' },
          { id: '8', type: 'image', image: image({ url: 'avatar:person.p1' }) },
          { id: '9', type: 'events', calendarKey: 'c1' }, { id: '10', type: 'divider' }, null,
          { id: '11', type: 'button', cta: { label: 'x', url: '/person/p1', style: 'primary' } },
          { id: '12', type: 'before-after', before: image(), after: image({ url: 'x' }) },
        ],
      },
    });
    const sent = expect.objectContaining({ url: SHOWN, actionUrl: '' });
    expect(content).toEqual({ htmlContent: '' });
    expect(properties).toEqual({
      blocks: [
        { id: '1', type: 'text', html: 'clean(a)', htmlI18n: { en: 'clean(b)' } },
        { id: '2', type: 'columns', columns: [{ size: 6, blocks: [{ id: '3', type: 'text', html: 'clean(c)' }] }, { size: 6, blocks: [{ id: '5', type: 'image', image: sent }] }] },
        { id: '6', type: 'callout', html: 'clean(d)', tone: 'primary' },
        { id: '7', type: 'gallery', images: [sent], layout: 'grid' },
        { id: '10', type: 'divider' },
      ],
    });
  });
});

describe('guestImageUrl', () => {
  it.each([
    ['tenant/t1/section/s1/eis.jpg', SHOWN],
    ['https://bkaiser.imgix.net/tenant/t1/section/s1/eis.jpg?w=9000', SHOWN],
    ['tenant/t1/a b/ü#1.jpg', 'https://bkaiser.imgix.net/tenant/t1/a%20b/%C3%BC%231.jpg?auto=format&fit=max&w=1600'],
    ['general/flags/aq.svg', 'https://bkaiser.imgix.net/general/flags/aq.svg?auto=format&fit=max&w=1600'],
    ['tenant/t1/x.gif', 'https://bkaiser.imgix.net/tenant/t1/x.gif?fit=max&w=1600'],
    ['https://example.org/a.jpg', 'https://example.org/a.jpg'],
    ['http://example.org/a.jpg', 'https://example.org/a.jpg'],
    ['http://bkaiser.imgix.net/tenant/t1/section/s1/eis.jpg', SHOWN],
    ['https://BKAISER.imgix.net./tenant/t1/section/s1/eis.jpg', SHOWN],
    ['https://notstorage.googleapis.com.example.org/a.jpg', 'https://notstorage.googleapis.com.example.org/a.jpg'],
  ])('%s', (url, expected) => {
    expect(guestImageUrl(url, ['t1'])).toBe(expected);
  });

  it.each([
    '', 5, undefined, 'avatar:person.p1', 'icon:x', 'abc', 'assets/x.png', '//example.org/a.jpg', 'javascript:alert(1)', 'data:text/html,x', 'data:image/svg+xml;base64,AAAA',
    'tenant/t2/section/s1/a.jpg', 'tenant/t1/../t2/a.jpg', 'tenant/t1//a.jpg', 'tenant/t1/private/a.jpg', 'tenant/t1/person/p1/a.jpg', 'tenant/t1/x/avatar/a.jpg', 'tenant/t1/x/', 'tenant/t1\\a.jpg',
    'https://bkaiser.imgix.net/tenant/t2/a.jpg', 'https://bkaiser.imgix.net/tenant/t1/%2e%2e/t2/a.jpg', 'https://bkaiser.imgix.net/%E0%A4%A.jpg', 'https://bkaiser-private.imgix.net/tenant/t1/a.jpg?s=1',
    'https://firebasestorage.googleapis.com/v0/b/x/o/a.jpg?token=1', 'https://storage.googleapis.com/x/a.jpg',
    'http://bkaiser-private.imgix.net/a.jpg', 'https://bkaiser-private.imgix.net./a.jpg', 'https://BKAISER-private.imgix.net../a.jpg', 'https://bucket.storage.googleapis.com/a.jpg', 'https://Bucket.Storage.googleapis.com./a.jpg',
    'https://bkaiser.imgix.net./tenant/t2/a.jpg', 'http://bkaiser.imgix.net/tenant/t2/a.jpg', 'https://user:pw@example.org/a.jpg',
  ])('refuses %s', (url) => {
    expect(guestImageUrl(url, ['t1'])).toBeUndefined();
  });
});

describe('guestLink', () => {
  it.each(['https://example.org/a?b#c', 'http://example.org', 'mailto:a@example.org', 'tel:+41', '/private/abc/c-contentpage', '/public/abc/m', '/journal', '/journal/j1'])('keeps %s', (url) => {
    expect(guestLink(url)).toBe(url);
  });

  it.each(['', 5, undefined, '/person/p1', '/private', 'news', '#x', 'a.html', 'http://u:p@example.org', 'http:///x', '//example.org', 'javascript:alert(1)', 'java\nscript:alert(1)', 'https:\\\\x', '/journal/j1/f1', 'https://u:p@example.org'])('drops %s', (url) => {
    expect(guestLink(url)).toBeUndefined();
  });

  it.each([
    ['https://app.example/private/abc/m?x=1#y', '/private/abc/m'], ['https://app.example/public/abc', '/public/abc/c-contentpage'], ['http://APP.example./private/abc/m', '/private/abc/m'],
    ['https://app.example/journal/j1', '/journal/j1'], ['https://other.example/person/p1', 'https://other.example/person/p1'], ['https://sub.app.example/x', 'https://sub.app.example/x'],
    ['/private/abc/m', '/private/abc/m'],
  ])('with the app known: %s becomes %s', (url, expected) => {
    expect(guestLink(url, 'https://app.example')).toBe(expected);
  });

  it.each([
    'https://app.example/person/p1', 'http://app.example/person/p1', 'https://APP.example./person/p1', 'https://app.example:443/person/p1', 'https://app%2Eexample/person/p1',
    'https://app.example', 'https://app.example/', 'https://app.example?/private/abc/m', 'https://app.example//evil.org/x', 'https://app.example/private/../person/p1', 'https://app.example/%70erson/p1',
  ])('with the app known: drops %s', (url) => {
    expect(guestLink(url, 'https://app.example')).toBeUndefined();
  });

  it.each(['', 'nonsense', 'https://'])('an unusable app address %j changes nothing', (appUrl) => {
    expect(guestLink('https://example.org/x', appUrl)).toBe('https://example.org/x');
  });
});

describe('guestPageSections: an embedded website', () => {
  it('sends the address and the height only', () => {
    const result = one({ type: 'iframe', title: 'Webcam', properties: { url: 'https://hlkf.panomax.com/x?y=1', height: 'L', style: 'width:1px', secret: 's' } });
    expect(result).toMatchObject({ type: 'iframe', title: 'Webcam' });
    expect(result?.properties).toEqual({ url: 'https://hlkf.panomax.com/x?y=1', height: 'L' });
  });

  it.each(['https://example.org/', 'http://hlkf.panomax.com/', 'javascript:alert(1)', '', undefined, 5])('holds back %j', (url) => {
    expect(one({ type: 'iframe', properties: { url } })).toBeUndefined();
  });
});

describe('guestPageSections: an image map', () => {
  const area = (extra: Data = {}) => ({ id: 'd9', label: 'Deck <9>', caption: 'Sonne\nDach', action: { type: 1, url: '/person/p1' }, image: { type: 0, url: 'tenant/t1/d9.png', credit: 'X' }, ...extra });
  const map = (properties: Data) => one({ type: 'imagemap', title: 'Deckplan', properties });

  it('becomes an article with name, text and picture of each area', () => {
    const result = map({ panel: 'detail', areas: [area(), area({ image: undefined }), 'x'] });
    expect(result).toMatchObject({ type: 'article', title: 'Deckplan' });
    expect(result?.properties['blocks']).toEqual([
      { type: 'text', html: expect.stringContaining('<h3>Deck &lt;9&gt;</h3><p>Sonne<br />Dach</p>') },
      { type: 'image', image: expect.objectContaining({ url: expect.stringContaining('tenant/t1/d9.png'), actionUrl: '' }) },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/person|credit/);
  });

  it('shows a text only where the map shows it too', () => {
    expect(JSON.stringify(map({ panel: 'image', areas: [area()] }))).not.toContain('Sonne');
  });

  it.each<[string, Data]>([['no panel', { panel: 'none', areas: [area()] }], ['a table', { panel: 'table', areas: [area()] }], ['no areas', { panel: 'detail' }]])('is held back with %s', (_name, properties) => {
    expect(map(properties)).toBeUndefined();
  });
});

describe('guestPageImage', () => {
  const picture = (url: string) => ({ type: 0, url, label: '' });
  const outline = (extra: Data) => [guestSectionOutline(section(extra), 't1')].flatMap((s) => s ?? []);
  const album = outline({ type: 'album', properties: { images: [picture('tenant/t2/no.jpg'), picture('tenant/t1/a.jpg'), picture('tenant/t1/b.jpg')] } });

  it('takes the banner, else the first picture that a guest may see, in the size of a card', () => {
    expect(guestPageImage(page({ bannerUrl: 'tenant/t1/banner.jpg' }), album)).toBe('https://bkaiser.imgix.net/tenant/t1/banner.jpg?auto=format&fit=max&w=800');
    expect(guestPageImage(page({ bannerUrl: 'tenant/t2/banner.jpg' }), album)).toBe('https://bkaiser.imgix.net/tenant/t1/a.jpg?auto=format&fit=max&w=800');
  });

  it('finds the picture in a block, and prefers the big one of a hero to its logo', () => {
    expect(guestPageImage(page(), outline({ properties: { blocks: [{ type: 'text', html: 'x' }, { type: 'image', image: picture('tenant/t1/c.jpg') }] } }))).toContain('/c.jpg');
    expect(guestPageImage(page(), outline({ type: 'hero', properties: { logo: picture('tenant/t1/logo.png'), hero: picture('tenant/t1/hero.jpg') } }))).toContain('/hero.jpg');
  });

  it('gives none without a picture and for an embedded one', () => {
    expect(guestPageImage(page(), outline({}))).toBeUndefined();
    expect(guestPageImage(page({ bannerUrl: 'data:image/png;base64,AAAA' }), [])).toBeUndefined();
  });
});

describe('albumPageKeys', () => {
  it('takes the pages behind the pictures of an album, each once, and nothing from an article', () => {
    const images = ['/private/p1/m', '/private/p1/m', '/public/p2/m', '/person/x', 'https://example.org/private/p3/m', 'https://t1.example/private/p4/m', ''].map((actionUrl) => ({ type: 0, url: 'tenant/t1/a.jpg', actionUrl }));
    const album = guestSectionOutline(section({ type: 'album', properties: { images } }), 't1', 'https://t1.example');
    const article = guestSectionOutline(section({ properties: { images: [{ type: 0, url: 'tenant/t1/a.jpg', actionUrl: '/private/p5/m' }] } }), 't1');
    expect(albumPageKeys([album, article].flatMap((s) => s ?? []))).toEqual(['p1', 'p2', 'p4']);
  });
});
