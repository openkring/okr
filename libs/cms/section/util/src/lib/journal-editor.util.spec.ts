import { describe, expect, it } from 'vitest';

import { ImageConfig, MapConfig, SectionModel, SectionType } from '@okr/shared-models';

import { journalModeSectionFields } from './journal-mode.util';
import {
  JOURNAL_GRAPHICAL_EDITORS, journalMapView, journalMapZoom, journalSectionResult, missingPhotoUrl, opensJournalCanvas, withDisplayUrls, withMapZoom,
  journalVideoErrors, withoutDisplayUrls, withVideoClips,
} from './journal-editor.util';

const img = (label: string): ImageConfig => ({ label, url: '', altText: `alt ${label}` } as unknown as ImageConfig);
const section = (type: string, properties: Record<string, unknown>, extra: Record<string, unknown> = {}): SectionModel =>
  ({ okey: 's', type, title: 'T', subTitle: 'sub', content: { htmlContent: '<p>x</p>' }, properties, ...extra }) as unknown as SectionModel;
const article = (labels: string[]): SectionModel => section('article', { images: labels.map(img) });

const deepFreeze = <T>(value: T): T => {
  if (typeof value === 'object' && value !== null) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
};

describe('JOURNAL_GRAPHICAL_EDITORS', () => {
  it('names the four canvas types', () => expect([...JOURNAL_GRAPHICAL_EDITORS].sort()).toEqual(['article', 'hero', 'map', 'video']));
});

describe('opensJournalCanvas', () => {
  it('is closed for every type while the list is empty', () =>
    expect(['hero', 'article', 'album', 'video', 'map', 'track'].some((t) => opensJournalCanvas(t as SectionType, []))).toBe(false));
  it('is open by default for the canvas types, never for album or track', () => {
    expect(['hero', 'article', 'video', 'map'].every((t) => opensJournalCanvas(t as SectionType))).toBe(true);
    expect(opensJournalCanvas('album')).toBe(false);
    expect(opensJournalCanvas('track')).toBe(false);
  });
  it('never opens album or track', () => {
    expect(opensJournalCanvas('album', ['album', 'track'])).toBe(false);
    expect(opensJournalCanvas('track', ['album', 'track'])).toBe(false);
  });
  it('opens a named type only', () => {
    expect(opensJournalCanvas('hero', ['hero'])).toBe(true);
    expect(opensJournalCanvas('map', ['hero'])).toBe(false);
  });
});

describe('display urls', () => {
  const sections: [string, SectionModel][] = [
    ['hero', section('hero', { hero: img('c'), overlay: 'o' })],
    ['article', article(['a', 'b'])],
    ['video', section('video', { clips: [img('v1'), img('v2')] })],
    ['map', section('map', { zoom: 5 })],
    ['article with blocks', section('article', { blocks: [
      { id: '1', type: 'image', image: img('a') },
      { id: '2', type: 'gallery', images: [img('b'), img('c')] },
      { id: '3', type: 'columns', columns: [{ size: 12, blocks: [{ id: '4', type: 'image', image: img('d') }] }] },
      { id: '5', type: 'before-after', before: img('e'), after: img('f') },
    ] })],
  ];
  it.each(sections)('filling and removing gives the input: %s', (_name, s) =>
    expect(withoutDisplayUrls(withDisplayUrls(s, (i) => `file:///${i.label}.jpg`))).toEqual(s));
  it('fills the url of every reference', () => {
    const filled = withDisplayUrls(sections[4][1], (i) => `u:${i.label}`);
    const blocks = (filled.properties as unknown as { blocks: any[] }).blocks;
    expect(blocks[0].image.url).toBe('u:a');
    expect(blocks[1].images.map((i: ImageConfig) => i.url)).toEqual(['u:b', 'u:c']);
    expect(blocks[2].columns[0].blocks[0].image.url).toBe('u:d');
    expect(blocks[3].after.url).toBe('u:f');
  });
  it('leaves a reference without label alone', () => {
    const s = section('article', { images: [{ ...img(''), url: 'keep' }] });
    expect(withDisplayUrls(s, () => 'x')).toEqual(s);
    expect(withoutDisplayUrls(s)).toEqual(s);
  });
  it('keeps a photo without a url, in order', () => {
    const filled = withDisplayUrls(article(['a', 'b', 'c']), (i) => (i.label === 'b' ? missingPhotoUrl('x') : `file:///${i.label}`));
    expect((filled.properties as unknown as { images: ImageConfig[] }).images.map((i) => i.label)).toEqual(['a', 'b', 'c']);
  });
  it('does not mutate', () => {
    const s = deepFreeze(article(['a']));
    expect(() => withDisplayUrls(s, () => 'u')).not.toThrow();
    expect(() => withoutDisplayUrls(s)).not.toThrow();
  });
  it('escapes the frame text', () => expect(decodeURIComponent(missingPhotoUrl('<b>&"'))).toContain('&lt;b&gt;&amp;'));
  it('is an svg data url', () => expect(missingPhotoUrl('x')).toMatch(/^data:image\/svg\+xml/));
});

describe('journalSectionResult', () => {
  const opened = section('article', { images: [img('a')], legacy: 1 }, { roleNeeded: 'admin', tags: 't' });
  it('drops blocks, urls and foreign properties', () => {
    const edited = { ...opened, subTitle: 'x', properties: { ...opened.properties, blocks: [], cta: {}, images: [{ ...img('a'), url: 'u' }] } };
    const result = journalSectionResult(opened, edited as unknown as SectionModel);
    expect(result.subTitle).toBe(opened.subTitle);
    expect(Object.keys(result.properties as object)).not.toContain('blocks');
    expect(Object.keys(result.properties as object)).not.toContain('cta');
    expect(JSON.stringify(result)).not.toContain('"url":"u"');
  });
  it('keeps what the form edits: title, text, feedback and the journal properties', () => {
    const feedback = { comments: false, reactions: true, imageComments: true, imageReactions: true };
    const edited = { ...opened, title: 'New', content: { htmlContent: '<p>y</p>' }, feedback, properties: { ...opened.properties, images: [img('a'), img('b')] } };
    const result = journalSectionResult(opened, edited as unknown as SectionModel);
    expect(result.title).toBe('New');
    expect(result.content.htmlContent).toBe('<p>y</p>');
    expect(result.feedback).toEqual(feedback);
    expect((result.properties as unknown as { images: ImageConfig[] }).images.map((i) => i.label)).toEqual(['a', 'b']);
  });
  it.each(['hero', 'article', 'album', 'video', 'map', 'track'])('an edit of title and text is kept for %s', (type) => {
    const o = section(type, {});
    const result = journalSectionResult(o, { ...o, title: 'E', content: { htmlContent: 'E' } } as unknown as SectionModel);
    expect([result.title, result.content.htmlContent]).toEqual(['E', 'E']);
  });
  it('keeps a property of the opened section that the journal does not edit', () => {
    const result = journalSectionResult(opened, { ...opened, properties: { images: [] } } as unknown as SectionModel);
    expect((result.properties as unknown as Record<string, unknown>)['legacy']).toBe(1);
    expect((result as unknown as Record<string, unknown>)['roleNeeded']).toBe('admin');
  });
  describe('every property the journal form can write', () => {
    it.each(['hero', 'article', 'album', 'video', 'map', 'track'] as const)('%s: an edit of each is kept, nothing else of the opened section changes', (type) => {
      const fields = journalModeSectionFields(type);
      const opened = section(type, { legacy: 1, display: 'banner', ...Object.fromEntries(fields.map((f) => [f, 'old'])) });
      for (const field of fields) {
        const edited = { ...opened, properties: { ...(opened.properties as object), [field]: 'new' } } as unknown as SectionModel;
        const result = journalSectionResult(opened, edited).properties as unknown as Record<string, unknown>;
        expect(result[field]).toBe('new');
        expect(result['legacy']).toBe(1);
        expect(result['display']).toBe('banner');
        for (const other of fields.filter((f) => f !== field)) expect(result[other]).toBe('old');
      }
    });
    it('a stored hero display survives an edit of the height', () => {
      const opened = section('hero', { display: 'banner', height: 'tall' });
      const edited = { ...opened, properties: { height: 'short' } } as unknown as SectionModel;   // the form leaves the others out
      expect(journalSectionResult(opened, edited).properties).toEqual({ display: 'banner', height: 'short' });
    });
  });
});

describe('the map on the canvas', () => {
  const config = (zoom: number): MapConfig => ({ centerLatitude: 0, centerLongitude: 0, zoom, useCurrentLocationAsCenter: false, showRoute: true });
  const ctx = {
    center: [-60, -62] as [number, number], pins: [{ key: 'fp1' }], route: [[-60, -62], [-61, -63]] as [number, number][],
    baseLayers: [{ id: 'world' }, { id: 'google-satellite' }], fallbackBaseId: 'world',
  };

  it('rounds and limits', () => expect([journalMapZoom(7.4), journalMapZoom(0), journalMapZoom(22)]).toEqual([7, 1, 19]));
  it('keeps the stored zoom without a gesture', () => { const c = config(18); expect(withMapZoom(c, undefined)).toBe(c); });
  it('stores the zoom of a gesture', () => expect(withMapZoom(config(8), 9.6).zoom).toBe(10));
  it('a gesture that ends at the stored zoom changes nothing', () => { const c = config(8); expect(withMapZoom(c, 8.2)).toBe(c); });
  it('a gesture changes only the zoom', () => expect(withMapZoom({ ...config(8), layer: 'world' }, 9)).toEqual({ ...config(8), layer: 'world', zoom: 9 }));
  it('shows centre, pins, route, layers and the chosen layer', () =>
    expect(journalMapView({ ...config(8), layer: 'google-satellite' }, ctx)).toEqual({
      center: ctx.center, zoom: 8, pins: ctx.pins, route: ctx.route, baseLayers: ctx.baseLayers, selectedBaseId: 'google-satellite',
    }));
  it('hides the route', () => {
    expect(journalMapView({ ...config(8), showRoute: false }, ctx).route).toEqual([]);
    expect(journalMapView({ ...config(8), showRoute: undefined }, ctx).route).toEqual([]);
  });
  it('falls back for a layer this device does not have', () => {
    const cfg = { ...config(8), layer: 'offline-osm' };
    expect(journalMapView(cfg, ctx).selectedBaseId).toBe(ctx.fallbackBaseId);
    expect(cfg.layer).toBe('offline-osm');
  });
  it('a zoom field that is being typed (no number) leaves the zoom to the map', () => expect(journalMapView(config(NaN), ctx).zoom).toBeUndefined());
});

describe('withVideoClips', () => {
  const opened = deepFreeze(section('video', { clips: [img('a'), img('b'), img('c')], legacy: 1 }));
  it('replaces the clips only: no url, no aspectRatio, nothing else of the settings', () => {
    const next = withVideoClips(opened, [img('a'), img('c')]);
    expect(next).toEqual({ ...opened, properties: { clips: [img('a'), img('c')], legacy: 1 } });
    expect(Object.keys(next.properties ?? {}).sort()).toEqual(['clips', 'legacy']);
  });
  it('gives a new section its first clips, without defaults', () =>
    expect(withVideoClips(section('video', {}), [img('a')]).properties).toEqual({ clips: [img('a')] }));
  it('is the same object when the clips are equal', () => {
    expect(withVideoClips(opened, [img('a'), img('b'), img('c')])).toBe(opened);
    const empty = section('video', {});
    expect(withVideoClips(empty, [])).toBe(empty);
  });
  it('keeps a changed order', () =>
    expect(withVideoClips(opened, [img('c'), img('a'), img('b')]).properties).toMatchObject({ clips: [img('c'), img('a'), img('b')] }));
});

describe('journalVideoErrors', () => {
  const required = ['@cms/section/feature.validation.clipsRequired'];
  it('without clips: asks for a video instead of a link', () => {
    expect(journalVideoErrors({ url: ['videoRequired'], title: ['t'] }, section('video', {}))).toEqual({ title: ['t'], clips: required });
    expect(journalVideoErrors({}, section('video', { clips: [] }))).toEqual({ clips: required });
  });
  it('with clips: the errors of the suite without those of the link', () =>
    expect(journalVideoErrors({ url: ['x'], clips: ['tooMany'] }, section('video', { clips: [img('a')] }))).toEqual({ clips: ['tooMany'] }));
});
