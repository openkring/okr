import { describe, expect, it } from 'vitest';

import {
  journalArticleParts, journalArticleResult, journalMapView, journalSectionResult, withDisplayUrls, withHeroFocus, withJournalPhotos, withJournalText, withMapZoom,
  withVideoClips,
} from '@okr/cms-section-util';
import { ArticleSection, HeroSection, IMAGE_CONFIG_SHAPE, MapSection, VideoSection } from '@okr/shared-models';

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

  it('the change the editor makes when the second of three clips is removed: the record gets the two others, without urls', () => {
    const edited = withVideoClips(opened, [clips[0], clips[2]]);
    const shown = withDisplayUrls(edited, (i) => `file:///${i.label}`);
    expect(changedSectionFields(before, journalSectionResult(opened, shown))).toEqual({ p_clips: [img('a'), img('c')] });
  });
});

describe('the article on the canvas', () => {
  /** what the editor does: parts, an edit, the result, the journal's own filter */
  const closedAfter = (before: SectionView, edit: (parts: ArticleSection) => ArticleSection) => {
    const opened = sectionModelOf(before, 'scs') as ArticleSection;
    return changedSectionFields(before, journalSectionResult(opened, journalArticleResult(opened, edit(journalArticleParts(opened)))));
  };
  const before = view({ properties: { images: [img('a')], imageLayout: 'row', legacy: 1 } });

  it.each([
    ['without properties', view({})],
    ['with one photo', before],
    ['with several photos and a legacy property', view({ properties: stored.article })],
    ['with a partial image style', view({ properties: { images: [img('a'), img('b')], imageStyle: { width: '50' } } })],
    ['with an empty text', view({ htmlContent: '' })],
    ['with html the editor would write differently', view({ htmlContent: '<P style="color:red">A<br/>&nbsp;</P><div>B</div>' })],
  ])('opened and closed %s writes nothing', (_name, unchanged) => {
    expect(closedAfter(unchanged, (parts) => parts)).toEqual({});
    expect(closedAfter(unchanged, (parts) => withDisplayUrls(parts, (i) => `file:///${i.label}`))).toEqual({});
  });
  it('a changed text writes only the text', () =>
    expect(closedAfter(before, (parts) => withJournalText(parts, '<p>New</p>'))).toEqual({ htmlContent: '<p>New</p>' }));
  it('added photos write only the photos', () =>
    expect(closedAfter(before, (parts) => withJournalPhotos(parts, { ...parts.properties, images: [img('a'), img('b')] })))
      .toEqual({ p_images: [img('a'), img('b')] }));
  it('a photo added and removed again writes nothing', () =>
    expect(closedAfter(before, (parts) => {
      const added = withJournalPhotos(parts, { ...parts.properties, images: [img('a'), img('b')] });
      return withJournalPhotos(added, { ...added.properties, images: [img('a')] });
    })).toEqual({}));
  it('all photos removed and added again write nothing, whatever layout and style are stored', () => {
    const images = [img('a'), img('b')];
    const styled = view({ properties: { images, imageLayout: 'row', imageStyle: { width: '50' } } });
    expect(closedAfter(styled, (parts) => {
      const none = withJournalPhotos(parts, { ...parts.properties, images: [] });
      return withJournalPhotos(none, { ...none.properties, images });
    })).toEqual({});
  });
  // a decision, not an accident: the journal's article has no blocks, so the first save takes stored ones out of the record
  it('stored blocks are removed, and nothing else is written', () =>
    expect(closedAfter(view({ properties: { images: [img('a')], blocks: [{ id: 'old', type: 'text', html: '<p>old</p>' }] } }), (parts) => parts))
      .toEqual({ p_blocks: null }));
});
