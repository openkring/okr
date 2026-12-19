import { describe, expect, it } from 'vitest';

import { journalMapView, journalSectionResult, withDisplayUrls, withHeroFocus, withMapZoom } from '@okr/cms-section-util';
import { HeroSection, IMAGE_CONFIG_SHAPE, MapSection, VideoSection } from '@okr/shared-models';

import { SectionView } from './journal-view.util';
import { changedSectionFields, sectionModelOf } from './journal-section.util';

const img = (label: string) => ({ ...IMAGE_CONFIG_SHAPE, label, url: '', altText: `alt ${label}` });

/** `legacy` is a stored property that no editor knows. */
const stored = {
  hero: { hero: img('c'), height: 'tall', legacy: 1 },
  article: { images: [img('a'), img('b')], legacy: 1 },
  video: { clips: [img('v1'), img('v2')], legacy: 1 },
  map: { zoom: 7, showRoute: true, legacy: 1 },
} as const;

const view = (p: Partial<SectionView>): SectionView =>
  ({ key: 's1', type: 'article', title: 'T', htmlContent: '<p>x</p>', properties: {}, order: 'V', authorKey: 'bruno', hlcs: {}, conflict: false, ...p });

describe('opening and closing a section editor', () => {
  it.each(['hero', 'article', 'video', 'map'] as const)('opening and closing %s writes nothing', (type) => {
    const before = view({ type, properties: stored[type] });
    const opened = sectionModelOf(before, 'scs');
    const shown = withDisplayUrls(opened, (i) => `file:///${i.label}`);
    expect(changedSectionFields(before, journalSectionResult(opened, shown))).toEqual({});
  });

  it.each(['hero', 'article', 'album', 'video', 'map', 'track'] as const)('an edit of title and text in the form is written for %s', (type) => {
    const before = view({ type, properties: {} });
    const opened = sectionModelOf(before, 'scs');
    const edited = { ...opened, title: 'New', content: { ...opened.content, htmlContent: '<p>y</p>' } };
    expect(changedSectionFields(before, journalSectionResult(opened, edited))).toEqual({ title: 'New', htmlContent: '<p>y</p>' });
  });

  it('an edited feedback survives', () => {
    const before = view({ type: 'article' });
    const opened = sectionModelOf(before, 'scs');
    const feedback = { comments: false, reactions: true, imageComments: true, imageReactions: true };
    expect(changedSectionFields(before, journalSectionResult(opened, { ...opened, feedback }))).toEqual({ feedback });
  });
});

describe('the hero on the canvas', () => {
  it('writes only the focus', () => {
    const before = view({ type: 'hero', properties: { hero: img('a'), focus: 'top', legacy: 1 } });
    const opened = sectionModelOf(before, 'scs') as HeroSection;
    const edited = { ...opened, properties: withHeroFocus(opened.properties, 'center') };
    expect(changedSectionFields(before, journalSectionResult(opened, edited))).toEqual({ p_focus: null });
  });
});

describe('the map on the canvas', () => {
  const before = view({ type: 'map', properties: { zoom: 18, layer: 'google-satellite', showRoute: true, legacy: 1 } });
  const opened = sectionModelOf(before, 'scs') as MapSection;
  const context = { center: [-60, -62] as [number, number], pins: [], route: [], baseLayers: [{ id: 'world' }], fallbackBaseId: 'world' };
  const closedAfter = (gesture: number | undefined) =>
    changedSectionFields(before, journalSectionResult(opened, { ...opened, properties: withMapZoom(opened.properties, gesture) }));

  it('opened and closed without a gesture writes nothing, also when the layer falls back', () => {
    expect(journalMapView(opened.properties, context).selectedBaseId).toBe('world');
    expect(closedAfter(undefined)).toEqual({});
  });
  it('a gesture writes only the zoom', () => expect(closedAfter(9)).toEqual({ p_zoom: 9 }));
});

describe('the video on the canvas', () => {
  const clips = [img('a'), img('b'), img('c')];
  const before = view({ type: 'video', properties: { clips, legacy: 1 } });
  const opened = sectionModelOf(before, 'scs') as VideoSection;

  it('removing the second of three clips writes only the two others, without urls and without a link or format', () => {
    const edited = { ...opened, properties: { ...opened.properties, clips: [clips[0], clips[2]] } };
    const shown = withDisplayUrls(edited, (i) => `file:///${i.label}`);
    expect(changedSectionFields(before, journalSectionResult(opened, shown))).toEqual({ p_clips: [img('a'), img('c')] });
  });
});
