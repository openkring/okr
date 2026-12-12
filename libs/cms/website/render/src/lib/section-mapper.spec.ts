import { describe, expect, it } from 'vitest';

import { blocksFromClassic, convertsExactly } from '@okr/shared-models';

import type { PublicLocation } from './location-source';
import { isColorBand, mapArticleColors, mapCalendarKey, mapSection, type SectionDoc, mapSlideshow, toImgixUrl } from './section-mapper';

const sanitize = (html: string) => html;
const map = (s: SectionDoc) => mapSection('sec1', s, new Map(), sanitize) as Record<string, unknown>;

describe('mapCalendarKey (events section name = calendar key, spec 1.165 EV3)', () => {
  it('keeps an explicit calendar key', () => {
    expect(mapCalendarKey('reparatur')).toBe('reparatur');
  });

  it.each(['', 'all', 'my', 'public', '  ', undefined])('maps %j to all public events', raw => {
    expect(mapCalendarKey(raw)).toBe('');
  });

  it('trims the key', () => {
    expect(mapCalendarKey('  kiss ')).toBe('kiss');
  });

  it('drops a key with characters a calendar key never has', () => {
    expect(mapCalendarKey('a"b<c')).toBe('');
  });
});

describe('mapSection events / news', () => {
  it('maps the events section name to its calendar', () => {
    const out = map({ type: 'events', name: 'reparatur', properties: { maxEvents: 5 } });
    expect(out['calendar']).toBe('reparatur');
    expect(out['maxItems']).toBe(5);
  });

  it('maps the link target: _blank opens a new tab, anything else the same tab', () => {
    expect(map({ type: 'events', name: 'all', properties: { linkTarget: '_blank' } })['linkTarget']).toBe('_blank');
    expect(map({ type: 'events', name: 'all', properties: { linkTarget: '_self' } })['linkTarget']).toBe('');
    expect(map({ type: 'events', name: 'all' })['linkTarget']).toBe('');
  });

  it('shows all public events for the all calendar', () => {
    expect(map({ type: 'events', name: 'all' })['calendar']).toBe('');
  });

  it('maps the news tag', () => {
    expect(map({ type: 'news', name: 'news', properties: { tag: 'kiss' } })['tag']).toBe('kiss');
  });

  it('maps a missing news tag to empty', () => {
    expect(map({ type: 'news', name: 'news' })['tag']).toBe('');
  });
});

describe('mapSection tiles, image variant (spec 1.165 §10.1)', () => {
  const tiles = (items: unknown[], variant = 'image') => map({ type: 'tiles', name: 'gruppen', properties: { variant, columns: 3, items } });

  it('keeps a title-less tile that has text and drops one with neither (spec 1.216)', () => {
    const items = tiles([{ text: '```\ngit clone x\n```', tone: 'primary' }, { tone: 'primary' }], 'card')['items'] as Record<string, unknown>[];
    expect(items).toHaveLength(1);
    expect(items[0]['textHtml']).toContain('<pre><code>');
  });

  it('keeps the image variant', () => {
    expect(tiles([{ title: 'Reparatur Café', tone: 'primary' }])['variant']).toBe('image');
  });

  it('maps an unknown variant to stat', () => {
    expect(tiles([{ value: '12', tone: 'primary' }], 'fancy')['variant']).toBe('stat');
  });

  it('builds an imgix url for a stored image path, cropped for cover', () => {
    const [t] = tiles([{ title: 'SMäRT', imageUrl: 'tenant/la21staefa/groups/smaert.jpg', tone: 'primary' }])['items'] as Record<string, unknown>[];
    expect(t['imageSrc']).toBe('https://bkaiser.imgix.net/tenant/la21staefa/groups/smaert.jpg?w=640&h=480&fit=crop&auto=format,compress');
    expect(t['imageFit']).toBe('cover');
  });

  it('keeps the whole logo for contain', () => {
    const [t] = tiles([{ title: 'KISS', imageUrl: 'tenant/la21staefa/logo/kiss.png', imageFit: 'contain', tone: 'primary' }])['items'] as Record<string, unknown>[];
    expect(t['imageSrc']).toBe('https://bkaiser.imgix.net/tenant/la21staefa/logo/kiss.png?w=640&h=480&fit=max&auto=format,compress');
    expect(t['imageFit']).toBe('contain');
  });

  it('keeps a tile without image and still shows its title', () => {
    const [t] = tiles([{ title: 'Gut Wohnen', text: 'Wohnraum für alle', tone: 'primary' }])['items'] as Record<string, unknown>[];
    expect(t['imageSrc']).toBe('');
    expect(t['title']).toBe('Gut Wohnen');
  });

  it('drops an image url that is not a storage path or https', () => {
    const [t] = tiles([{ title: 'X', imageUrl: 'javascript:alert(1)', tone: 'primary' }])['items'] as Record<string, unknown>[];
    expect(t['imageSrc']).toBe('');
  });

  it('ignores the image on a card tile', () => {
    const [t] = tiles([{ title: 'X', imageUrl: 'tenant/x.jpg', tone: 'primary' }], 'card')['items'] as Record<string, unknown>[];
    expect(t['imageSrc']).toBe('');
  });
});

describe('mapSection tiles, logos layout with linked title and background (SDG goals of a project)', () => {
  const sdg = (props: Record<string, unknown>) => map({ type: 'tiles', name: 'sdg', title: 'Ziele', properties: {
    variant: 'card', columns: 6, layout: 'logos',
    items: [{ title: '4 Hochwertige Bildung', url: 'https://www.un.org/sustainabledevelopment/education/', imageUrl: 'tenant/la21staefa/sdg/sdg04.svg', tone: 'primary' }],
    ...props,
  } });

  it('shows the pictures of a logos layout whatever variant is stored', () => {
    const out = sdg({});
    expect(out['layout']).toBe('logos');
    expect(out['variant']).toBe('image');
    expect((out['items'] as Record<string, unknown>[])[0]['imageSrc']).toContain('/tenant/la21staefa/sdg/sdg04.svg?');
  });

  it('maps a safe title link and a hex background', () => {
    const out = sdg({ titleUrl: 'https://unric.org/de/17ziele', background: ' #976C8B ' });
    expect(out['titleUrl']).toBe('https://unric.org/de/17ziele');
    expect(out['background']).toBe('#976C8B');
    expect(out['lightText']).toBe(true);
  });

  it('draws aubergine text on a light background (the lilac SDG band)', () => {
    expect(sdg({ background: '#E2D6E2' })['lightText']).toBe(false);
    expect(sdg({})['lightText']).toBe(false);
  });

  it('drops an unsafe title link and a background that is no hex colour', () => {
    const out = sdg({ titleUrl: 'javascript:alert(1)', background: 'red;position:fixed' });
    expect(out['titleUrl']).toBe('');
    expect(out['background']).toBe('');
  });

  it('keeps group cards in the grid even when logos is stored', () => {
    expect(sdg({ source: 'groups' })['layout']).toBe('grid');
  });
});

describe('mapSection tiles, source folders (bka-website-cms §5.4)', () => {
  const folderTile = { value: '', icon: '', iconSrc: '', text: '3 Bilder', linkLabel: '', title: 'Natur', url: '/themen/natur', tone: 'primary', imageSrc: 'https://x/n.jpg', imageFit: 'cover', color: '', kicker: '', subtitle: '', chips: [], facts: [], wide: false, textHtml: '', imageSrcDark: '' };
  const section: SectionDoc = { type: 'tiles', name: 'themen', properties: { source: 'folders', linkLabel: 'Ansehen', items: [{ title: 'ignored', tone: 'primary' }] } };

  it('tiles source folders maps the folder tiles and ignores items', () => {
    const r = mapSection('sec1', section, new Map(), sanitize, 'de', undefined, [], undefined, undefined, [folderTile as never]) as Record<string, unknown>;
    expect(r['variant']).toBe('image');
    const items = r['items'] as { title: string; linkLabel: string }[];
    expect(items.map((i) => [i.title, i.linkLabel])).toEqual([['Natur', 'Ansehen']]);
  });

  it('tiles source folders on a site without folderGalleries renders no items', () => {
    const r = map(section);
    expect(r['items']).toEqual([]);
    expect(r['type']).toBe('tiles');
  });
});

describe('mapSection map (spec 1.165 §10.2)', () => {
  it('maps the centre, zoom and the subtitle as label', () => {
    const out = map({ type: 'map', name: 'ort', title: 'So findest du uns', subTitle: 'Goethestrasse 14, 8712 Stäfa',
      properties: { centerLatitude: 47.2412, centerLongitude: 8.7236, zoom: 17, useCurrentLocationAsCenter: false } });
    expect(out).toMatchObject({ type: 'map', title: 'So findest du uns', lat: 47.2412, lng: 8.7236, zoom: 17, label: 'Goethestrasse 14, 8712 Stäfa' });
  });

  it('clamps the zoom to 1–19 and defaults it to 16', () => {
    const base = { type: 'map', name: 'ort', properties: { centerLatitude: 47, centerLongitude: 8 } };
    expect(map({ ...base, properties: { ...base.properties, zoom: 25 } })['zoom']).toBe(19);
    expect(map(base)['zoom']).toBe(16);
  });

  it('marks a map without usable coordinates, so the template draws nothing', () => {
    expect(map({ type: 'map', name: 'x', properties: { centerLatitude: 'abc', centerLongitude: 8 } })['hasPosition']).toBe(false);
    expect(map({ type: 'map', name: 'x', properties: { centerLatitude: 95, centerLongitude: 8 } })['hasPosition']).toBe(false);
  });

  it('marks a usable map', () => {
    expect(map({ type: 'map', name: 'x', properties: { centerLatitude: 47.2, centerLongitude: 8.7 } })['hasPosition']).toBe(true);
  });
});

describe('mapSection video embeds without cookies (spec 1.165 §12)', () => {
  it('serves a youtube id from youtube-nocookie', () => {
    expect(map({ type: 'video', name: 'v', properties: { url: 'XSu0f8rh2w4' } })['url']).toBe('https://www.youtube-nocookie.com/embed/XSu0f8rh2w4');
  });

  it('rewrites a full youtube embed url to youtube-nocookie', () => {
    expect(map({ type: 'video', name: 'v', properties: { url: 'https://www.youtube.com/embed/XSu0f8rh2w4?feature=oembed' } })['url'])
      .toBe('https://www.youtube-nocookie.com/embed/XSu0f8rh2w4?feature=oembed');
  });

  it('leaves another provider alone', () => {
    expect(map({ type: 'video', name: 'v', properties: { url: 'https://player.vimeo.com/video/1' } })['url']).toBe('https://player.vimeo.com/video/1');
  });

  it('hands the aspect ratio on as CSS, 16 / 9 when absent or unknown', () => {
    expect(map({ type: 'video', name: 'v', properties: { url: 'XSu0f8rh2w4', aspectRatio: '9:16' } })['aspectRatio']).toBe('9 / 16');
    expect(map({ type: 'video', name: 'v', properties: { url: 'XSu0f8rh2w4' } })['aspectRatio']).toBe('16 / 9');
    expect(map({ type: 'video', name: 'v', properties: { url: 'XSu0f8rh2w4', aspectRatio: '1; color: red' } })['aspectRatio']).toBe('16 / 9');
  });
});

describe('isColorBand', () => {
  it('is an article with emphasis banner and its own background', () => {
    expect(isColorBand({ type: 'article', emphasis: 'banner', background: '#7B85BE' })).toBe(true);
    expect(isColorBand({ type: 'article', emphasis: 'none', background: '#7B85BE' })).toBe(false);
    expect(isColorBand({ type: 'article', emphasis: 'banner', background: '' })).toBe(false);
    expect(isColorBand({ type: 'hero', emphasis: 'banner', background: '#7B85BE' })).toBe(false);
    expect(isColorBand(undefined)).toBe(false);
  });
});

describe('mapSlideshow', () => {
  const imgs = [{ url: 'tenant/la21staefa/hero/a.jpg', altText: 'A' }, { url: 'tenant/la21staefa/hero/b.jpg' }];

  it('maps the la21staefa header with wide imgix crops', () => {
    const show = mapSlideshow({ effect: 'fade', autoplay: true, interval: 3, duration: 1 }, undefined, imgs);
    expect(show).toMatchObject({ effect: 'fade', autoplay: true, interval: 3, duration: 1 });
    expect(show?.slides[0]).toEqual({ url: 'https://bkaiser.imgix.net/tenant/la21staefa/hero/a.jpg?w=1600&h=600&fit=crop&auto=format,compress', alt: 'A' });
  });

  it('keeps the swipe slider for none, a grid layout or no image', () => {
    expect(mapSlideshow({ effect: 'none' }, undefined, imgs)).toBeUndefined();
    expect(mapSlideshow({ effect: 'fade' }, 'mosaic', imgs)).toBeUndefined();
    expect(mapSlideshow({ effect: 'fade' }, undefined, [])).toBeUndefined();
    expect(mapSlideshow(undefined, undefined, imgs)).toBeUndefined();
  });

  it('makes a single image a still header picture (one slide)', () => {
    expect(mapSlideshow({ effect: 'fade' }, 'slider', imgs.slice(0, 1))?.slides).toHaveLength(1);
  });

  it('clamps times and drops unsafe image paths', () => {
    const show = mapSlideshow({ effect: 'zoom', interval: 99, duration: 0 }, 'slider', [...imgs, { url: '../x' }]);
    expect(show).toMatchObject({ interval: 30, duration: 0.2 });
    expect(show?.slides).toHaveLength(2);
  });
});

describe('article layout side-by-side (whole images in a row, caption below)', () => {
  const qr = (n: string) => ({ url: `tenant/la21staefa/page/p/${n}.webp`, altText: n, overlay: `QR-Code ${n}`, label: '' });
  const article = (images: unknown[], position = 1, extra: Record<string, unknown> = {}): SectionDoc => ({
    type: 'article', title: 'Spende', content: { htmlContent: '', position },
    properties: { images, imageLayout: 'side-by-side', imageStyle: { captionPosition: 'none' }, ...extra },
  });

  it('renders a row with every image and its own caption below, centred, even when the style hides captions', () => {
    const out = map(article([qr('TWINT'), qr('PostFinance')]));
    expect(out['imageRow']).toBe(true);
    expect(out['imagePosition']).toBe('top');
    const imgs = out['images'] as { caption: string; captionPosition: string; captionCss: { textAlign: string } }[];
    expect(imgs.map(i => i.caption)).toEqual(['QR-Code TWINT', 'QR-Code PostFinance']);
    expect(imgs.every(i => i.captionPosition === 'bottom' && i.captionCss.textAlign === 'center')).toBe(true);
    expect(out['slideshow']).toBeUndefined();
  });

  it('keeps the natural size, or a fixed px height as a square (the 150 px QR codes)', () => {
    expect(map(article([qr('TWINT')]))['imageHeight']).toBe(0);
    const out = map(article([qr('TWINT'), qr('PostFinance')], 1, { imageStyle: { width: '150px', height: '150px' } }));
    expect(out['imageRow']).toBe(true);
    expect(out['imageHeight']).toBe(150);
  });

  it('applies to a single image and ignores left/right', () => {
    const out = map(article([qr('TWINT')], 4));
    expect(out['imageRow']).toBe(true);
    expect(out['imagePosition']).toBe('top');
  });

  it('puts the row below the text when position is bottom', () => {
    expect(map(article([qr('a'), qr('b')], 2))['imagePosition']).toBe('bottom');
  });

  it('never falls back to the section title as caption', () => {
    const out = map(article([{ url: 'x/a.webp', altText: 'a' }]));
    expect((out['images'] as { caption: string }[])[0].caption).toBe('');
  });

  it('other layouts keep the old rendering', () => {
    const out = map(article([qr('a'), qr('b')], 1, { imageLayout: 'pair' }));
    expect(out['imageRow']).toBeUndefined();
  });
});

describe('article layout stacked (Untereinander: whole images one below the other)', () => {
  const pic = (n: string) => ({ url: `tenant/scs/section/s/${n}.jpg`, altText: n, overlay: `Bild ${n}`, label: '' });
  const article = (images: unknown[], position = 1, extra: Record<string, unknown> = {}): SectionDoc => ({
    type: 'article', title: 'Regatta', content: { htmlContent: '<p>x</p>', position },
    properties: { images, imageLayout: 'stacked', ...extra },
  });

  it('renders every image in a column above the text, no slider, no slideshow', () => {
    const out = map(article([pic('a'), pic('b'), pic('c')], 1, { slideshow: { effect: 'fade' } }));
    expect(out['imageColumn']).toBe(true);
    expect(out['imageRow']).toBeUndefined();
    expect(out['imagePosition']).toBe('top');
    expect(out['imageHeight']).toBe(0);
    expect((out['images'] as unknown[]).length).toBe(3);
    expect(out['slideshow']).toBeUndefined();
    expect(out['title']).toBe('Regatta');
  });

  it('puts the column below the text when position is bottom, and top for left/right', () => {
    expect(map(article([pic('a'), pic('b')], 2))['imagePosition']).toBe('bottom');
    expect(map(article([pic('a'), pic('b')], 4))['imagePosition']).toBe('top');
  });

  it('a single image keeps its own position (stacked needs two or more)', () => {
    const out = map(article([pic('a')], 4));
    expect(out['imageColumn']).toBeUndefined();
    expect(out['imagePosition']).toBe('right');
  });
});

describe('toImgixUrl', () => {
  it('serves svg icon paths as they are', () => {
    expect(toImgixUrl('logo/filetypes/pdf.svg')).toBe('https://bkaiser.imgix.net/logo/filetypes/pdf.svg');
  });
  it('tolerates a query or hash on an svg, converts a raster layer', () => {
    expect(toImgixUrl('x/scene.svg?v=2')).toBe('https://bkaiser.imgix.net/x/scene.svg?v=2');
    expect(toImgixUrl('x/scene.svg#a')).toBe('https://bkaiser.imgix.net/x/scene.svg#a');
    expect(toImgixUrl('x/layer.jpg')).toContain('?auto=compress,format=jpg');
  });
  it('keeps transparency for png/webp/gif/avif sources', () => {
    expect(toImgixUrl('a/logo.webp')).toBe('https://bkaiser.imgix.net/a/logo.webp?auto=format,compress');
    expect(toImgixUrl('a/logo.PNG')).toBe('https://bkaiser.imgix.net/a/logo.PNG?auto=format,compress');
  });

  it('serves photos as jpg', () => {
    expect(toImgixUrl('a/photo.jpeg')).toBe('https://bkaiser.imgix.net/a/photo.jpeg?auto=compress,format=jpg');
  });

  it('passes urls through and empty stays empty', () => {
    expect(toImgixUrl('https://x.y/z.png')).toBe('https://x.y/z.png');
    expect(toImgixUrl('')).toBe('');
  });
});

describe('mapArticleColors', () => {
  it('has no background without a valid hex value', () => {
    expect(mapArticleColors({})).toEqual({ background: '', lightText: false });
    expect(mapArticleColors({ background: 'red;x:y', textColor: 'light' })).toEqual({ background: '', lightText: false });
  });

  it('chooses the text colour from the brightness when auto or absent', () => {
    expect(mapArticleColors({ background: '#3c163c' })).toEqual({ background: '#3c163c', lightText: true });
    expect(mapArticleColors({ background: '#59A4BF', textColor: 'auto' })).toEqual({ background: '#59A4BF', lightText: false });
  });

  it('lets an explicit text colour win', () => {
    expect(mapArticleColors({ background: '#59A4BF', textColor: 'light' })).toEqual({ background: '#59A4BF', lightText: true });
    expect(mapArticleColors({ background: '#3c163c', textColor: 'dark' })).toEqual({ background: '#3c163c', lightText: false });
  });

  it('reaches the public article', () => {
    const doc = { type: 'article', name: 'kiss', title: 'T', properties: { background: '#59A4BF', textColor: 'light', images: [] } } as unknown as SectionDoc;
    expect(map(doc)).toMatchObject({ type: 'article', background: '#59A4BF', lightText: true });
  });
});

describe('a migrated article maps like the original (spec 1.173 §8.1)', () => {
  const pic = (n: string, extra: Record<string, unknown> = {}) => ({ url: `tenant/scs/section/s/${n}.jpg`, altText: n, overlay: `Bild ${n}`, label: '', ...extra });
  const show = { effect: 'fade', autoplay: true, interval: 3, duration: 1 };
  const cta = { label: 'Los', labelI18n: { en: 'Go' }, url: '/los.html' };
  const captions = { captionPosition: 'bottom', height: '300px' };
  const article = (n: number, position: number | undefined, properties: Record<string, unknown> = {}, colSize?: number): SectionDoc => ({
    type: 'article', name: 'A', title: 'Titel', subTitle: 'Untertitel', content: { htmlContent: '<p>x</p>', position, colSize },
    properties: { images: ['a', 'b', 'c'].slice(0, n).map((name) => pic(name)), ...properties },
  });
  // the article fixtures of this file, and every shape of §8.1
  const fixtures: [string, SectionDoc][] = [
    ...[0, 1, 2, 3, 4].flatMap((position): [string, SectionDoc][] => [0, 1, 2, 3].flatMap((n): [string, SectionDoc][] => [
      [`${n} images at ${position}`, article(n, position)],
      [`${n} images at ${position}, styled`, article(n, position, { imageStyle: captions, cta, contentI18n: { en: '<p>y</p>' } })],
      ...['slider', 'stacked', 'side-by-side', 'pair', 'mosaic'].map((imageLayout): [string, SectionDoc] =>
        [`${n} images at ${position}, ${imageLayout}`, article(n, position, { imageLayout, imageStyle: captions })]),
      [`${n} images at ${position}, stacked with a slideshow`, article(n, position, { imageLayout: 'stacked', slideshow: show })],
      ...(n === 1 && position > 2 ? [] : [[`${n} images at ${position}, slideshow`, article(n, position, { slideshow: show })] as [string, SectionDoc]]),
    ])),
    ...[1, 4, 6, 11].flatMap((colSize): [string, SectionDoc][] => [[`left ${colSize}`, article(1, 3, {}, colSize)], [`right ${colSize}`, article(1, 4, {}, colSize)]]),
    ['no position', article(1, undefined)],
    ['the twint codes', article(2, 1, { imageLayout: 'side-by-side', imageStyle: { width: '150px', height: '150px' } })],
    ['a coloured band', article(1, 3, { emphasis: 'banner', background: '#3c163c', textColor: 'light', titleI18n: { en: 'Title' }, introI18n: { en: 'x' } })],
    ['no type, no content', { title: 'T', properties: { background: '#59A4BF', images: [] } }],
    ['nothing', {}],
  ];
  const drawn = (doc: SectionDoc, lang: string): Record<string, unknown> => {
    const out = { ...(mapSection('sec1', doc, new Map(), sanitize, lang) as Record<string, unknown>) };
    // the templates read neither of them then
    if (out['imagePosition'] !== 'left' && out['imagePosition'] !== 'right') delete out['imageColSize'];
    if ((out['images'] as unknown[]).length === 0) delete out['imageHeight'];
    return out;
  };

  it.each(fixtures)('%s', (_name, original) => {
    expect(convertsExactly(original)).toBe(true);
    const converted = blocksFromClassic(original);
    const { images: _i, imageStyle: _s, imageLayout: _l, slideshow: _w, cta: _c, contentI18n: _t, ...kept } = original.properties ?? {};
    const migrated: SectionDoc = { ...original, content: undefined, properties: { ...kept, ...converted } };
    // the old fields may stay next to the blocks; they are ignored
    const both: SectionDoc = { ...original, content: { htmlContent: 'alt', position: 2 }, properties: { ...original.properties, ...converted } };
    for (const lang of ['de', 'en']) {
      expect(drawn(migrated, lang)).toEqual(drawn(original, lang));
      expect(drawn(both, lang)).toEqual(drawn(original, lang));
    }
  });

  it('an article with an image without url is not convertible', () => {
    expect(convertsExactly(article(0, 1, { images: [pic('a'), { url: '' }] }))).toBe(false);
  });
});

describe('mapSection hero facts, side image and title lines (spec 1.214 §5.3)', () => {
  const hero = (props: Record<string, unknown>, title = 'A\nB') => map({ type: 'hero', name: 'start', title, properties: props });

  it('maps facts, the facts label and the side image; splits the title into lines', () => {
    const h = hero({
      factsLabel: 'Auf einen Blick',
      facts: [{ label: 'Ort', value: 'Zürich' }, { label: 'Jahr', value: '**2026**', emphasis: true }],
      sideImage: { url: 'tenant/bkg/side.jpg', altText: 'Seite' },
    });
    expect(h['titleLines']).toEqual(['A', 'B']);
    expect(h['title']).toBe('A\nB');
    expect(h['factsLabel']).toBe('Auf einen Blick');
    expect(h['facts']).toEqual([
      { label: 'Ort', valueHtml: '<p>Zürich</p>', emphasis: false },
      { label: 'Jahr', valueHtml: '<p><strong>2026</strong></p>', emphasis: true },
    ]);
    expect((h['sideImage'] as { url: string }).url).toContain('side.jpg');
  });

  it('marks an accent word in titleLinesHtml and strips it from titleLines', () => {
    const h = hero({}, 'Die **Wende**\nbeginnt');
    expect(h['titleLines']).toEqual(['Die Wende', 'beginnt']);
    expect(h['titleLinesHtml']).toEqual(['Die <span class="accent">Wende</span>', 'beginnt']);
    expect(hero({})['titleLinesHtml']).toEqual(['A', 'B']);
  });

  it('drops blank title lines and entries without label or value, and caps at 12 facts', () => {
    const many = Array.from({ length: 13 }, (_, i) => ({ label: `L${i}`, value: `V${i}` }));
    const h = hero({ facts: [{ label: '', value: 'x' }, { label: 'y', value: ' ' }, ...many] }, ' A \n\n B ');
    expect(h['titleLines']).toEqual(['A', 'B']);
    expect((h['facts'] as unknown[]).length).toBe(12);
  });

  it('resolves the i18n variants for the language', () => {
    const h = mapSection('s', { type: 'hero', name: 'start', properties: {
      factsLabelI18n: { en: 'At a glance' }, facts: [{ label: 'Ort', labelI18n: { en: 'Place' }, value: 'Zürich', valueI18n: { en: 'Zurich' } }],
    } } as SectionDoc, new Map(), sanitize, 'en') as Record<string, unknown>;
    expect(h['factsLabel']).toBe('At a glance');
    expect(h['facts']).toEqual([{ label: 'Place', valueHtml: '<p>Zurich</p>', emphasis: false }]);
  });

  it('has empty defaults without facts', () => {
    const h = hero({});
    expect(h['facts']).toEqual([]);
    expect(h['sideImage']).toBeUndefined();
  });

  it('maps display banner through; absent and unknown values map to an empty string', () => {
    expect(hero({ display: 'banner' })['display']).toBe('banner');
    expect(hero({})['display']).toBe('');
    expect(hero({ display: 'x' })['display']).toBe('');
    expect(hero({ display: 42 })['display']).toBe('');
  });

  it('maps a banner hero without ctas and with an empty title without error', () => {
    const h = map({ type: 'hero', name: 'start', title: '', properties: { display: 'banner' } });
    expect(h['display']).toBe('banner');
    expect(h['ctas']).toEqual([]);
    expect(h['titleLines']).toEqual([]);
  });

  it('keeps ctas and title on a banner hero', () => {
    const h = hero({ display: 'banner', ctas: [{ label: 'Mehr', url: '/mehr', style: 'primary' }] }, 'Jetzt');
    expect(h['title']).toBe('Jetzt');
    expect((h['ctas'] as unknown[]).length).toBe(1);
  });
});

describe('mapSection tiles, extended card fields and carousel (spec 1.214 §5.4)', () => {
  const tiles = (items: unknown[], variant = 'card', extra: Record<string, unknown> = {}) =>
    map({ type: 'tiles', name: 't', properties: { variant, items, ...extra } });
  const first = (s: Record<string, unknown>) => (s['items'] as Record<string, unknown>[])[0];

  it('maps kicker, subtitle, chips, facts, wide and textHtml', () => {
    const t = first(tiles([{
      title: 'Kurs', kicker: 'Neu', subtitle: 'Sub', chips: ['a', ' ', 'b'], wide: true, text: '- **a** b',
      facts: [{ label: 'Dauer', value: '2 h' }],
    }]));
    expect(t['kicker']).toBe('Neu');
    expect(t['subtitle']).toBe('Sub');
    expect(t['chips']).toEqual(['a', 'b']);
    expect(t['wide']).toBe(true);
    expect(t['text']).toBe('- **a** b');
    expect(t['textHtml']).toBe('<ul><li><strong>a</strong> b</li></ul>');
    expect(t['facts']).toEqual([{ label: 'Dauer', valueHtml: '<p>2 h</p>', emphasis: false }]);
  });

  it('defaults the new fields', () => {
    const t = first(tiles([{ title: 'x' }]));
    expect(t).toMatchObject({ kicker: '', subtitle: '', chips: [], facts: [], wide: false, textHtml: '', imageSrcDark: '' });
  });

  it('builds the dark image on imgix and drops an unsafe path', () => {
    expect(first(tiles([{ title: 'x', imageUrl: 'a/b.png', imageUrlDark: 'a/b-dark.png' }], 'image'))['imageSrcDark'])
      .toBe('https://bkaiser.imgix.net/a/b-dark.png?w=640&h=480&fit=crop&auto=format,compress');
    expect(first(tiles([{ title: 'x', imageUrlDark: '../etc/passwd' }], 'image'))['imageSrcDark']).toBe('');
  });

  it('accepts layout carousel and falls back to grid', () => {
    expect(tiles([{ title: 'x' }], 'card', { layout: 'carousel' })['layout']).toBe('carousel');
    expect(tiles([{ title: 'x' }], 'card', { layout: 'bogus' })['layout']).toBe('grid');
  });

  it('resolves kicker and subtitle i18n', () => {
    const s = mapSection('s', { type: 'tiles', name: 't', properties: { variant: 'card', items: [
      { title: 'x', kicker: 'k', kickerI18n: { en: 'K' }, subtitle: 's', subtitleI18n: { en: 'S' } },
    ] } } as SectionDoc, new Map(), sanitize, 'en') as Record<string, unknown>;
    expect(first(s)).toMatchObject({ kicker: 'K', subtitle: 'S' });
  });
});

describe('mapSection form display (spec 1.214 §5.6)', () => {
  const form = (props: Record<string, unknown>) => map({ type: 'form', name: 'f', properties: { formKey: 'k', ...props } });
  it('maps dialog', () => expect(form({ display: 'dialog' })['display']).toBe('dialog'));
  it('defaults to inline', () => {
    expect(form({})['display']).toBe('inline');
    expect(form({ display: 'bogus' })['display']).toBe('inline');
  });
});

describe('mapSection contact (spec 1.214 §5.7: org data only)', () => {
  const ELEMENTS = [
    'title', 'subTitle', 'orgLogo', 'orgName', 'orgAddress', 'orgEmail', 'orgPhone',
    'personAvatar', 'personName', 'personAddress', 'personEmail', 'personPhone', 'map', 'form',
  ];
  const section: SectionDoc = {
    type: 'contact', name: 'kontakt', title: 'Kontakt', subTitle: 'Geschäftsführer',
    content: { htmlContent: '<p>UID</p>' },
    properties: {
      orgKey: 'bkg', personKey: 'bruno', showMap: true, showForm: true,
      rows: [{ columns: [{ width: 1, elements: ELEMENTS }] }],
    },
  } as unknown as SectionDoc;
  const contact = {
    orgName: 'bkaiser GmbH', orgLogoSrc: 'avatars/bkg.org.bkg/logo.png', orgAddressLines: ['Seestrasse 1', '8712 Stäfa'],
    personName: 'Bruno Kaiser', personAvatarSrc: 'avatars/person.bruno/p.jpg',
    // anything beyond PublicContact a careless loader might add must not reach the output
    email: 'secret@example.org', phone: '+41 79 000 00 00', personAddress: 'Privatweg 3',
  };

  it('draws exactly the PublicContact subset plus the section texts', () => {
    const out = mapSection('c', section, new Map(), sanitize, 'de', undefined, [], new Map([['bkg|bruno', contact]])) as Record<string, unknown>;
    expect(Object.keys(out).sort()).toEqual([
      'content', 'intro', 'kicker', 'name', 'orgAddressLines', 'orgLogoSrc', 'orgName', 'personAvatarSrc', 'personName', 'subTitle', 'title', 'type',
    ]);
    expect(out['orgName']).toBe('bkaiser GmbH');
    expect(out['orgAddressLines']).toEqual(['Seestrasse 1', '8712 Stäfa']);
    expect(out['personName']).toBe('Bruno Kaiser');
    expect(out['orgLogoSrc']).toBe('https://bkaiser.imgix.net/avatars/bkg.org.bkg/logo.png?w=400&h=400&fit=max');
    expect(out['personAvatarSrc']).toContain('https://bkaiser.imgix.net/avatars/person.bruno/p.jpg?');
    expect(out['subTitle']).toBe('Geschäftsführer');
    expect(out['content']).toBe('<p>UID</p>');
    const json = JSON.stringify(out);
    expect(json).not.toMatch(/email|phone|personAddress|map|secret@|Privatweg/i);
  });

  it('sanitizes the content through the injected sanitizer', () => {
    const out = mapSection('c', section, new Map(), () => 'CLEAN', 'de', undefined, [], new Map()) as Record<string, unknown>;
    expect(out['content']).toBe('CLEAN');
  });

  it('renders title and content with empty org / person fields when the contact is missing', () => {
    const out = mapSection('c', section, new Map(), sanitize, 'de', undefined, [], new Map()) as Record<string, unknown>;
    expect(out).toMatchObject({ type: 'contact', title: 'Kontakt', content: '<p>UID</p>', orgName: '', orgLogoSrc: '', orgAddressLines: [], personName: '', personAvatarSrc: '' });
  });

  it('never turns a url or traversal in an image path into an image', () => {
    const bad = { ...contact, orgLogoSrc: 'https://evil.example/x.png', personAvatarSrc: '../private/x.jpg' };
    const out = mapSection('c', section, new Map(), sanitize, 'de', undefined, [], new Map([['bkg|bruno', bad]])) as Record<string, unknown>;
    expect(out['orgLogoSrc']).toBe('');
    expect(out['personAvatarSrc']).toBe('');
  });
});

describe('mapSection album kicker (spec 1.214 §6)', () => {
  it('shows an intro placed above as the kicker, one placed below as the intro', () => {
    const above = map({ type: 'album', intro: 'Einblicke', introPosition: 'above', title: 'So sieht die App aus.', properties: { images: [] } } as SectionDoc);
    expect(above).toMatchObject({ type: 'album', kicker: 'Einblicke', intro: '', title: 'So sieht die App aus.' });
    const below = map({ type: 'album', intro: 'Ein paar Bildschirme', properties: { images: [] } } as SectionDoc);
    expect(below).toMatchObject({ kicker: '', intro: 'Ein paar Bildschirme' });
  });
});

describe('mapSection hero scene (Szene)', () => {
  const hero = (props: Record<string, unknown>) => map({ type: 'hero', name: 'start', title: 'A', properties: props });
  const colors = { background: '#102030', text: '#ffffff', accent: '#ff0000', accentText: '#000' };
  type Scene = { layers: { url: string }[]; colors?: unknown };

  it('maps layers through mapImage, svg unconverted, dropping layers without url', () => {
    const s = hero({ scene: { layers: [{ url: 'logo/scene/a.svg' }, { url: '' }, { url: 'x/b.svg' }], colors } })['scene'] as Scene;
    expect(s.layers.map(l => l.url)).toEqual(['https://bkaiser.imgix.net/logo/scene/a.svg', 'https://bkaiser.imgix.net/x/b.svg']);
    expect(s.layers[0].url).not.toMatch(/\?|fm=/);
    expect(s.colors).toEqual(colors);
  });

  it('exposes the layer alt text, empty for a decorative layer', () => {
    const s = hero({ scene: { layers: [{ url: 'a.svg', altText: 'Berge' }, { url: 'b.svg' }] } })['scene'] as { layers: { alt: string }[] };
    expect(s.layers.map(l => l.alt)).toEqual(['Berge', '']);
  });

  it('caps at 4 layers', () => {
    const s = hero({ scene: { layers: Array.from({ length: 5 }, (_, i) => ({ url: `a/${i}.svg` })) } })['scene'] as Scene;
    expect(s.layers.length).toBe(4);
  });

  it('colours are all or nothing', () => {
    const s = hero({ scene: { layers: [{ url: 'a.svg' }], colors: { ...colors, text: '#12' } } })['scene'] as Scene;
    expect(s.colors).toBeUndefined();
  });

  it('has no scene without one or without any layer url', () => {
    expect(hero({})['scene']).toBeUndefined();
    expect(hero({ scene: { layers: [{ url: '' }] } })['scene']).toBeUndefined();
  });

  it('maps scene and facts both', () => {
    const h = hero({ scene: { layers: [{ url: 'a.svg' }] }, facts: [{ label: 'Ort', value: 'Zürich' }] });
    expect(h['scene']).toBeDefined();
    expect((h['facts'] as unknown[]).length).toBe(1);
  });
});

describe('mapSection hero zoom and map Locations (spec 1.216 §4.3, §6.2)', () => {
  const mapL = (s: SectionDoc, locations?: ReadonlyMap<string, PublicLocation>) =>
    mapSection('sec1', s, new Map(), sanitize, 'de', undefined, [], undefined, locations) as Record<string, unknown>;
  const live = new Map<string, PublicLocation>([['loc1', { name: 'Haus live', latitude: 46.7, longitude: 8.8 }]]);
  const zoomHero = (zoom: Record<string, unknown>) =>
    ({ type: 'hero', name: 'h', title: 'T', properties: { variant: 'zoom', zoom: { locationKey: 'loc1', latitude: 1, longitude: 2, label: 'Snapshot', ...zoom } } }) as unknown as SectionDoc;

  it('uses the live Location (name wins over the snapshot label)', () => {
    const out = mapL(zoomHero({ zoom: 12, pitch: 30, bearing: 190 }), live);
    expect(out['variant']).toBe('zoom');
    const z = out['zoom'] as { lat: number; lng: number; label: string; plan: { final: Record<string, unknown> } };
    expect([z.lat, z.lng, z.label]).toEqual([46.7, 8.8, 'Haus live']);
    expect(z.plan.final).toMatchObject({ center: [8.8, 46.7], zoom: 12, pitch: 30, bearing: -170 });
  });

  it('falls back to the snapshot when the Location is not in the map', () => {
    const z = mapL(zoomHero({ latitude: 46.1, longitude: 8.1 }), new Map())['zoom'] as { lat: number; lng: number; label: string };
    expect([z.lat, z.lng, z.label]).toEqual([46.1, 8.1, 'Snapshot']);
    expect(mapL(zoomHero({ latitude: 46.1, longitude: 8.1 }))['variant']).toBe('zoom');
  });

  it.each([[{ latitude: 0, longitude: 0 }], [{ latitude: 91, longitude: 0.5 }], [{ latitude: NaN, longitude: 3 }], [{ latitude: '46', longitude: 8 }]])(
    'maps to a plain hero when there is no Location and the snapshot is unusable (%j)', (snap) => {
      const out = mapL(zoomHero(snap), new Map());
      expect(out).not.toHaveProperty('variant');
      expect(out).not.toHaveProperty('zoom');
    });

  it('a zoom hero wins over a scene (no scene is mapped next to the zoom)', () => {
    const both = zoomHero({ latitude: 46.1, longitude: 8.1 });
    (both.properties as Record<string, unknown>)['scene'] = { layers: [{ url: 'a/b.svg' }] };
    const out = mapL(both, new Map());
    expect(out['variant']).toBe('zoom');
    expect(out['scene']).toBeUndefined();
  });

  it('maps a hero without variant exactly as before', () => {
    const plain = { type: 'hero', name: 'h', title: 'T', properties: {} } as unknown as SectionDoc;
    const out = mapL(plain, live);
    expect(out).not.toHaveProperty('variant');
    expect(out).not.toHaveProperty('zoom');
    expect(out).toEqual(map(plain));
    const imageVariant = { type: 'hero', name: 'h', title: 'T', properties: { variant: 'image', zoom: { locationKey: 'loc1', latitude: 1, longitude: 2, label: 'x' } } } as unknown as SectionDoc;
    expect(mapL(imageVariant, live)).not.toHaveProperty('zoom');
  });

  const mapSec = (props: Record<string, unknown>, subTitle?: string) =>
    ({ type: 'map', name: 'ort', title: 'Ort', subTitle, properties: { centerLatitude: 47.2, centerLongitude: 8.7, ...props } }) as unknown as SectionDoc;

  it('map follows the live Location; label is the subtitle, else the Location name', () => {
    expect(mapL(mapSec({ centerLocationKey: 'loc1' }, 'Mein Pin'), live)).toMatchObject({ lat: 46.7, lng: 8.8, hasPosition: true, label: 'Mein Pin' });
    expect(mapL(mapSec({ centerLocationKey: 'loc1' }, ''), live)).toMatchObject({ lat: 46.7, lng: 8.8, label: 'Haus live' });
  });

  it('map treats a position of exactly 0/0 (live or snapshot) as unusable', () => {
    const zero = new Map<string, PublicLocation>([['z', { name: 'Null', latitude: 0, longitude: 0 }]]);
    expect(mapL(mapSec({ centerLocationKey: 'z' }, ''), zero)).toMatchObject({ hasPosition: false, lat: 0, lng: 0 });
    expect(mapL(mapSec({ centerLatitude: 0, centerLongitude: 0 }, ''), live)).toMatchObject({ hasPosition: false });
  });

  it('map falls back to its snapshot when the Location is missing, and ignores a Location without a key', () => {
    expect(mapL(mapSec({ centerLocationKey: 'gone' }, ''), live)).toMatchObject({ lat: 47.2, lng: 8.7, label: '' });
    expect(mapL(mapSec({}, ''), live)).toMatchObject({ lat: 47.2, lng: 8.7, label: '' });
  });
});
