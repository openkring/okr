import { describe, expect, it, vi } from 'vitest';
import { JournalBookModel, JournalChange } from '@okr/shared-models';
import { formatHlc } from './journal-hlc.util';
import { materialize } from './journal-merge.util';
import { footprintsOf } from './journal-view.util';
import { routeLengthKm } from './journal-map.util';
import { templateBoxes } from './journal-book-layout.util';
import { bookBlockHtml, BookFrame, BookInput, BookLabels, BookPage, bookPrintCandidates, coverImageKeyOf, COVER_PAGE_INDEX, layoutBook, playSymbolOf, PaginateText, stripEmoji, stripUndefined, journalPeriod, mapFileOf } from './journal-book.util';
import { localViewDateTime } from './journal-book-i18n';
import { coverLayout } from './journal-book-cover.util';
import { parseParentKey, reactionKey } from './journal-feedback.util';
import { conflictCopyKey } from './journal-conflict.util';
import { bookMapPlan, detailMapLayers } from './journal-book-map-plan.util';
import { GIBS_BLUE_MARBLE } from './journal-map.util';
import { encodeTrack } from '@okr/mobility-tracker-util';

class Sentinel { constructor(public readonly tag: string) {} }

describe('stripUndefined', () => {
  it('drops undefined values at every depth', () => {
    expect(stripUndefined({ a: 1, b: undefined, c: { d: undefined, e: 'x' }, f: [1, undefined, { g: undefined, h: 2 }] }))
      .toEqual({ a: 1, c: { e: 'x' }, f: [1, { h: 2 }] });
  });
  it('keeps class-instance sentinels as the same instance', () => {
    const s = new Sentinel('delete');
    const out = stripUndefined({ albums: { k: s }, x: undefined });
    expect(out.albums.k).toBe(s);
    expect('x' in out).toBe(false);
  });
  it('keeps null, false, 0 and empty values', () => {
    expect(stripUndefined({ a: null, b: false, c: 0, d: '', e: [] })).toEqual({ a: null, b: false, c: 0, d: '', e: [] });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// layoutBook

let n = 0;
function rec(entity: JournalChange['entity'], entityKey: string, fields: Record<string, unknown>, authorKey = 'bruno'): JournalChange {
  n += 1;
  const deviceId = `dev-${authorKey}`;
  return { id: `r${n}`, journalKey: 'j1', deviceId, seq: n, hlc: formatHlc({ wall: 1000 + n, counter: 0, deviceId }), authorKey, entity, entityKey, op: 'create', fields };
}
const journal = (fields: Record<string, unknown> = {}) => rec('journal', 'j1', { title: 'Antarktis', subTitle: 'Mit dem Schiff', startDate: '20270101', endDate: '20270110', ...fields });
const fp = (key: string, date: string, fields: Record<string, unknown> = {}) =>
  rec('footprint', key, { journalKey: 'j1', title: `Ort ${key}`, placeName: '', date, time: '10:00', publishState: 'published', ...fields });
const text = (key: string, footprintKey: string, order: string, html: string, author = 'bruno') =>
  rec('section', key, { footprintKey, type: 'article', htmlContent: html, order }, author);
const labels = (keys: string[]) => keys.map((label) => ({ label }));
const photos = (key: string, footprintKey: string, order: string, imageKeys: string[]) =>
  rec('section', key, { footprintKey, type: 'album', p_images: labels(imageKeys), order });
const article = (key: string, footprintKey: string, order: string, html: string, imageKeys: string[]) =>
  rec('section', key, { footprintKey, type: 'article', htmlContent: html, p_images: labels(imageKeys), order });
const hero = (key: string, footprintKey: string, order: string, cover: string) =>
  rec('section', key, { footprintKey, type: 'hero', p_hero: { label: cover }, order });
const img = (key: string, width = 4000, height = 3000) =>
  rec('image', key, { journalKey: 'j1', width, height, path2048: `${key}.jpg`, path400: `${key}-400.jpg`, localIdentifier: key });

const clip = (key: string) =>
  rec('image', key, { journalKey: 'j1', width: 1920, height: 1080, path2048: `${key}.jpg`, path400: `${key}-400.jpg`, videoPath: `${key}.mp4`, durationSec: 5, localIdentifier: key });
const video = (key: string, footprintKey: string, order: string, imageKeys: string[], html = '') =>
  rec('section', key, { footprintKey, type: 'video', p_clips: labels(imageKeys), htmlContent: html, order });

const LABELS: BookLabels = {
  day: 'Tag', stretch: 'Etappe', cumulative: 'Gesamt', km: 'km', photo: 'Foto', photos: 'Fotos', weather: 'Wetter',
  transportVia: 'Unterwegs mit', noTransport: 'ohne Angabe',
  transport: { plane: 'Flugzeug', ship: 'Schiff', bus: 'Bus', train: 'Zug', car: 'Auto', bike: 'Velo', foot: 'zu Fuss', row: 'Ruderboot', ski: 'Ski', motorbike: 'Motorrad' },
  north: 'N', south: 'S', east: 'O', west: 'W',
  comments: 'Kommentare', statsTitle: 'Die Reise in Zahlen', days: 'Tage', footprints: 'Fussabdrücke', totalKm: 'Strecke',
  southernmost: 'Südlichster Punkt', northernmost: 'Nördlichster Punkt', page: 'Seite',
  credit: 'Karten: NASA GIBS', colophon: 'Gemacht mit Kring',
};
const NAMES: Record<string, string> = { bruno: 'Bruno Kaiser', anna: 'Anna <Muster>' };
/** Test pagination: the html is cut at every page marker. */
const PAGINATE: PaginateText = (html) => html.split('<!--page-->');

function input(changes: JournalChange[], book: Partial<JournalBookModel> = {}, paginate: PaginateText = PAGINATE): BookInput {
  return {
    state: materialize(changes), journalKey: 'j1', book: { ...new JournalBookModel(), ...book }, labels: LABELS,
    authorName: (k) => NAMES[k] ?? k, paginate,
  };
}
const ofFootprint = (pages: BookPage[], key: string) => pages.filter((p) => p.footprintKey === key);
const texts = (page: BookPage | undefined, style?: string) =>
  (page?.frames ?? []).filter((f): f is Extract<BookFrame, { kind: 'text' }> => f.kind === 'text' && (!style || f.style === style)).map((f) => f.html).join('\n');
const photoKeys = (pages: BookPage[]) => pages.flatMap((p) => p.frames).flatMap((f) => (f.kind === 'photo' ? [f.imageKey] : []));

describe('layoutBook', () => {
  it('only published footprints are in the book, numbered 1…n in date order', () => {
    const { pages, title, period } = layoutBook(input([
      journal(), fp('b', '20270105'), fp('a', '20270103', { publishState: 'draft' }), fp('c', '20270102'),
    ]));
    const openings = pages.filter((p) => p.role === 'opening');
    expect(openings.map((p) => p.footprintKey)).toEqual(['c', 'b']);
    expect(texts(openings[0], 'title')).toContain('book-number">1<');
    expect(texts(openings[1], 'title')).toContain('book-number">2<');
    expect(pages[0].role).toBe('title');
    expect(texts(pages[0])).toContain('Antarktis');
    expect(texts(pages[0])).toContain('1.1.2027 – 10.1.2027');
    expect([title, period]).toEqual(['Antarktis', '1.1.2027 – 10.1.2027']);
    expect(pages.some((p) => p.footprintKey === 'a')).toBe(false);
  });

  it('the block order is kept: text, photos, text', () => {
    const { pages } = layoutBook(input([
      journal(), fp('f1', '20270102'), img('i1'), img('i2'), img('i3'),
      text('t1', 'f1', 'a', '<p>eins</p><!--page--><p>weiter</p>'), photos('p1', 'f1', 'b', ['i1', 'i2', 'i3']), text('t2', 'f1', 'c', '<p>zwei</p>'),
    ]));
    const own = ofFootprint(pages, 'f1');
    expect(own.map((p) => p.role)).toEqual(['opening', 'hero', 'text', 'photos', 'text']);
    expect(texts(own[0], 'body')).toContain('eins');
    expect(texts(own[2], 'body')).toContain('weiter');
    expect(own[3].blockKey).toBe('p1');
    expect(texts(own[4], 'body')).toContain('zwei');
  });

  it('an article is its text followed by its photos; the journal hero section is skipped', () => {
    const { pages } = layoutBook(input([
      journal(), fp('f1', '20270102'), img('c'), img('i1'), img('i2'),
      hero('h1', 'f1', 'a', 'c'), text('t0', 'f1', 'b', '<p>vorher</p><!--page--><p>mehr</p>'), article('a1', 'f1', 'c', '<p>Artikel</p>', ['i1', 'i2']),
    ]));
    const own = ofFootprint(pages, 'f1');
    expect(own.map((p) => p.role)).toEqual(['opening', 'hero', 'text', 'photos']);
    expect(own[1].frames.map((f) => (f.kind === 'photo' ? f.imageKey : ''))).toEqual(['i1']); // the hero page is the article's first photo, not the hero section's cover
    expect(texts(own[2], 'body')).toContain('Artikel');
    expect(own[3].blockKey).toBe('a1');
    expect(photoKeys(own)).not.toContain('c');
  });

  it('conflict copies do not reach the book', () => {
    const t1 = text('t1', 'f1', 'a', '<p>Original</p>');
    const p1 = photos('p1', 'f1', 'b', ['i1']);
    const set = (r: JournalChange, base: string): JournalChange => ({ ...r, op: 'set', bases: { [Object.keys(r.fields)[0]]: base } });
    const changes = [
      journal(), fp('f1', '20270102'), img('i1'), img('i2'), img('i3'), t1, p1,
      set(rec('section', 't1', { htmlContent: '<p>Anna</p>' }, 'anna'), t1.hlc), set(rec('section', 't1', { htmlContent: '<p>Bruno</p>' }), t1.hlc),
      set(rec('section', 'p1', { p_images: labels(['i2']) }, 'anna'), p1.hlc), set(rec('section', 'p1', { p_images: labels(['i3']) }), p1.hlc),
    ];
    const book = input(changes);
    expect(footprintsOf(book.state, 'j1')[0].sections.filter((b) => b.conflictOf)).toHaveLength(2); // the authors see both copies
    const { pages } = layoutBook(book);
    const all = pages.map((p) => texts(p)).join('\n');
    expect(all).toContain('Bruno</p>');
    expect(all).not.toContain('<p>Anna</p>');
    expect(all).not.toContain('Anna &lt;Muster&gt;'); // the copy's author is no book author
    expect(pages.every((p) => !p.blockKey?.includes('_c_'))).toBe(true);
    expect(photoKeys(pages)).not.toContain('i2');
    expect(bookPrintCandidates(book.state, 'j1', book.book, 'bruno').map((i) => i.key)).not.toContain('i2');
  });

  it('the hero photo is not repeated in its album', () => {
    const changes = [journal(), fp('f1', '20270102'), img('i1'), img('i2'), img('i3'), photos('p1', 'f1', 'a', ['i1', 'i2', 'i3'])];
    const { pages } = layoutBook(input(changes, { albums: { p1: { pages: [{ template: 'hero-2', imageKeys: ['i1', 'i2', 'i3'] }] } } }));
    const own = ofFootprint(pages, 'f1');
    expect(own[1].role).toBe('hero');
    expect(photoKeys([own[1]])).toEqual(['i1']);
    expect(photoKeys(own.slice(2))).toEqual(['i2', 'i3']);
    const hiddenHero = ofFootprint(layoutBook(input(changes, { hiddenImageKeys: ['i1'] })).pages, 'f1');
    expect(photoKeys([hiddenHero[1]])).toEqual(['i2']);
    expect(photoKeys(hiddenHero)).toEqual(['i2', 'i3']);
  });

  it("a text block carries its author's name", () => {
    const { pages } = layoutBook(input([journal(), fp('f1', '20270102'), text('t1', 'f1', 'a', '<p>Hallo</p>', 'anna')]));
    const body = texts(ofFootprint(pages, 'f1')[0], 'body');
    expect(body).toContain('<p>Hallo</p><p class="book-author">Anna &lt;Muster&gt;</p>');
  });

  it('an author without a name gets no name line (ruling R13), in text runs and comments', () => {
    const changes = [journal(), fp('f1', '20270102'), text('t1', 'f1', 'a', '<p>Hallo</p>', 'nobody'), text('t2', 'f1', 'b', '<p>Du</p>', 'anna')];
    const noName = { ...input(changes), authorName: (k: string) => (k === 'anna' ? NAMES['anna'] : '') };
    const body = texts(ofFootprint(layoutBook(noName).pages, 'f1')[0], 'body');
    expect(body).toBe('<p>Hallo</p><p>Du</p><p class="book-author">Anna &lt;Muster&gt;</p>');
    expect(body).not.toContain('<p class="book-author"></p>');
    // the title page lists only the named authors
    expect(texts(layoutBook(noName).pages[0], 'author')).toBe('<p>Anna &lt;Muster&gt;</p>');
  });

  it('empty paragraphs are dropped before pagination (the DOM and pdfkit would disagree on them)', () => {
    expect(bookBlockHtml('<p>eins</p><p></p><p> &nbsp; </p><p><br></p><p class="x"><br/></p><p>zwei</p>')).toBe('<p>eins</p><p>zwei</p>');
    expect(bookBlockHtml('<p>🐧</p>')).toBe('');
    const paginate = vi.fn(PAGINATE);
    layoutBook(input([journal(), fp('f1', '20270102'), text('t1', 'f1', 'a', '<p>eins</p><p></p><p>zwei</p>')], {}, paginate));
    expect(paginate.mock.calls.find((c) => c[1] === 'body')?.[0]).toBe('<p>eins</p><p>zwei</p><p class="book-author">Bruno Kaiser</p>');
    // a block of nothing but empty paragraphs is no text block at all
    const { pages } = layoutBook(input([journal(), fp('f1', '20270102'), text('t1', 'f1', 'a', '<p></p><p><br></p>')]));
    expect(texts(ofFootprint(pages, 'f1')[0], 'body')).toBe('');
  });

  it('the photo count of the opening page: «1 Foto», «2 Fotos», none at 0', () => {
    const count = (keys: string[]) => texts(ofFootprint(layoutBook(input([
      journal(), fp('f1', '20270102'), img('i1'), img('i2'), ...(keys.length > 0 ? [photos('p1', 'f1', 'a', keys)] : []),
    ])).pages, 'f1')[0], 'stats');
    expect(count(['i1'])).toContain('<p>1 Foto</p>');
    expect(count(['i1', 'i2'])).toContain('<p>2 Fotos</p>');
    expect(count([])).not.toMatch(/Foto/);
  });

  it('consecutive text blocks flow on together', () => {
    const paginate = vi.fn(PAGINATE);
    const { pages } = layoutBook(input([
      journal(), fp('f1', '20270102'), text('t1', 'f1', 'a', '<p>eins</p>'), text('t2', 'f1', 'b', '<p>zwei</p>', 'anna'),
    ], {}, paginate));
    const own = ofFootprint(pages, 'f1');
    expect(own.map((p) => p.role)).toEqual(['opening']);
    expect(paginate).toHaveBeenCalledTimes(1);
    const body = texts(own[0], 'body');
    expect(body.indexOf('eins')).toBeLessThan(body.indexOf('Bruno Kaiser'));
    expect(body.indexOf('Bruno Kaiser')).toBeLessThan(body.indexOf('zwei'));
    expect(body).toContain('Anna &lt;Muster&gt;');
  });

  it('a footprint without blocks gives only its opening page', () => {
    const { pages } = layoutBook(input([journal(), fp('f1', '20270102'), fp('f2', '20270103'), text('t1', 'f2', 'a', '<p>x</p>')]));
    expect(ofFootprint(pages, 'f1').map((p) => p.role)).toEqual(['opening']);
  });

  it('comments appear only when switched on, only the chosen ones, with the footprint\'s reaction count', () => {
    const comment = (key: string, text: string, at: string) =>
      rec('comment', key, { parentKey: 'section.t1', footprintKey: 'f1', text, authorName: `Gast ${key}`, createdAt: at }, `guest-${key}`);
    // active reactions of any emoji on any parent within the footprint count; inactive ones and old likes do not
    const react = (person: string, parentKey: string, emoji: string, active = true) =>
      rec('reaction', reactionKey(parseParentKey(parentKey) ?? { kind: 'section', id: '' }, person, emoji) ?? '', { parentKey, footprintKey: 'f1', emoji, active, createdAt: '2027-01-02T10:00:00Z' }, person);
    const changes = [
      journal(), fp('f1', '20270102'), fp('f2', '20270103'), text('t1', 'f1', 'a', '<p>x</p>'),
      comment('c1', 'Schön', '2027-01-02T10:00:00Z'), comment('c2', 'Nicht gewählt', '2027-01-02T11:00:00Z'), comment('c3', 'Toll & gut', '2027-01-02T12:00:00Z'),
      react('anna', 'section.t1', '❤️'), react('beat', 'image.i1', '👍'), react('eva', 'section.t1', '😂', false),
      rec('reaction', 'f1_carl', { footprintKey: 'f1', type: 'like' }, 'carl'),
    ];
    const off = layoutBook(input(changes, { footprints: { f1: { showComments: false, commentKeys: ['c1'] } } })).pages;
    expect(off.some((p) => p.role === 'comments')).toBe(false);
    const on = layoutBook(input(changes, { footprints: { f1: { showComments: true, commentKeys: ['c3', 'c1'] } } })).pages;
    const own = ofFootprint(on, 'f1');
    expect(own.map((p) => p.role)).toEqual(['opening', 'comments']);
    const html = texts(own[1], 'comment');
    expect(html).toContain('Schön');
    expect(html).toContain('Toll &amp; gut');
    expect(html).toContain('Gast c3');
    expect(html).not.toContain('Nicht gewählt');
    expect(html.indexOf('Schön')).toBeLessThan(html.indexOf('Toll'));
    expect(html).toContain('♥ 2');
    expect(ofFootprint(on, 'f2').map((p) => p.role)).toEqual(['opening']);
  });

  it('hidden photos are neither on a page nor counted in the stats', () => {
    const { pages, stats } = layoutBook(input(
      [journal(), fp('f1', '20270102'), img('i1'), img('i2'), img('i3'), photos('p1', 'f1', 'a', ['i1', 'i2', 'i3'])],
      { hiddenImageKeys: ['i2'] },
    ));
    expect(photoKeys(pages)).not.toContain('i2');
    expect(photoKeys(pages).sort()).toEqual(['i1', 'i3']);
    expect(stats.photos).toBe(2);
    expect(texts(ofFootprint(pages, 'f1')[0], 'stats')).toContain('2 Fotos');
  });

  it('a footprint without position has no stretch', () => {
    const { pages, mapFiles, stats } = layoutBook(input([
      journal(), fp('f1', '20270102', { latitude: -54.8, longitude: -68.3 }), fp('f2', '20270103'),
      fp('f3', '20270104', { latitude: -62.0, longitude: -58.0, transport: 'ship' }),
    ]));
    const map = (p: BookPage) => p.frames.find((f) => f.kind === 'map');
    const [o1, o2, o3] = pages.filter((p) => p.role === 'opening');
    expect(map(o1)).toBeUndefined();
    expect(map(o2)).toBeUndefined();
    expect(texts(o2, 'stats')).toContain('Etappe: – km');
    expect(map(o3)).toMatchObject({ kind: 'map', file: 'book-map-f3.jpg' });
    const km = routeLengthKm([[-54.8, -68.3], [-62.0, -58.0]]);
    expect(texts(o3, 'stats')).toContain(`Etappe: ${km} km · Unterwegs mit Schiff`);
    expect(stats.km).toBe(km);
    expect(mapFiles).toEqual(['book-map-overview.jpg', 'book-map-f3.jpg']);
    expect(pages[1].role).toBe('overview');
    expect(pages[1].frames.find((f) => f.kind === 'map')).toMatchObject({ file: 'book-map-overview.jpg' });
  });

  it('stats: days, km per transport, extreme latitude', () => {
    const south = layoutBook(input([
      journal(),
      fp('f1', '20270101', { latitude: -54.8, longitude: -68.3 }),
      fp('f2', '20270103', { latitude: -63.0, longitude: -60.6, transport: 'ship' }),
      fp('f3', '20270105', { latitude: -62.0, longitude: -58.0 }),
      fp('f4', '20270108', { latitude: -54.8, longitude: -68.3, transport: 'plane' }),
    ]));
    const leg = (a: [number, number], b: [number, number]) => routeLengthKm([a, b]);
    const ship = leg([-54.8, -68.3], [-63.0, -60.6]);
    const none = leg([-63.0, -60.6], [-62.0, -58.0]);
    expect(south.stats.days).toBe(10);
    expect(south.stats.footprints).toBe(4);
    expect(south.stats.kmByTransport['ship']).toBe(ship);
    expect(south.stats.kmByTransport['none']).toBe(none);
    expect(south.stats.kmByTransport['plane']).toBeGreaterThan(0);
    expect(south.stats.km).toBe(ship + none + south.stats.kmByTransport['plane']);
    expect(south.stats.extremeLat).toBe(-63.0);
    expect(texts(ofFootprint(south.pages, 'f2')[0], 'stats')).toContain('Tag 3');
    const statsPage = south.pages.find((p) => p.role === 'stats');
    expect(texts(statsPage, 'stats')).toContain('Südlichster Punkt: 63° 0′ S');
    expect(texts(statsPage, 'stats')).toContain('ohne Angabe');
    expect(texts(statsPage)).toContain('Gemacht mit Kring');
    const north = layoutBook(input([journal({ endDate: '' }), fp('f1', '20270101', { latitude: 47.4, longitude: 8.5 }), fp('f2', '20270104', { latitude: 64.1, longitude: -21.9 })]));
    expect(north.stats.extremeLat).toBe(64.1);
    expect(north.stats.days).toBe(4);
    expect(texts(north.pages.find((p) => p.role === 'stats'), 'stats')).toContain('Nördlichster Punkt: 64° 6′ N');
  });

  it('pages are padded with blank pages to the page multiple', () => {
    const changes = [journal(), fp('f1', '20270102'), fp('f2', '20270103')];
    const four = layoutBook(input(changes)).pages; // title, 2 openings, stats = 4
    expect(four.length).toBe(4);
    const six = layoutBook(input(changes, { print: { bleedMm: 3, pageMultiple: 6, iccProfile: 'fogra39', cover: 'none' } })).pages;
    expect(six.length).toBe(6);
    expect(six.slice(4).map((p) => [p.role, p.frames.length])).toEqual([['blank', 0], ['blank', 0]]);
    const five = layoutBook(input([...changes, fp('f3', '20270104')])).pages;
    expect(five.length).toBe(8);
    expect(five[4].role).toBe('stats');
  });

  it('the cover photo defaults to the journal cover, else the first photo', () => {
    // the journal cover (JournalModel.cover, an ImageConfig on the Firestore doc) is not in the change-log state,
    // so the default falls through to the first visible photo of the first published footprint
    const changes = [
      journal(), fp('d', '20270101', { publishState: 'draft' }), img('i0'), photos('p0', 'd', 'a', ['i0']),
      fp('f1', '20270102'), text('t1', 'f1', 'a', '<p>x</p>'), fp('f2', '20270103'), img('i1'), img('i2'), img('i3'), photos('p2', 'f2', 'a', ['i1', 'i2']),
    ];
    const state = materialize(changes);
    const book = (b: Partial<JournalBookModel>): JournalBookModel => ({ ...new JournalBookModel(), ...b });
    expect(coverImageKeyOf(state, 'j1', book({ coverImageKey: 'i3' }))).toBe('i3');
    expect(coverImageKeyOf(state, 'j1', book({ coverImageKey: 'unknown' }))).toBe('i1');
    expect(coverImageKeyOf(state, 'j1', book({}))).toBe('i1');
    expect(coverImageKeyOf(state, 'j1', book({ hiddenImageKeys: ['i1'] }))).toBe('i2');
    expect(coverImageKeyOf(state, 'j1', book({ hiddenImageKeys: ['i1', 'i2'] }))).toBeUndefined();
    const bookInput = input(changes, { print: { bleedMm: 3, pageMultiple: 4, iccProfile: 'fogra39', cover: 'softcover', spineMm: 8 } });
    const layout = layoutBook(bookInput);
    expect(layout.coverImageKey).toBe('i1');
    const cover = coverLayout(bookInput.book, layout.title, layout.period, layout.coverImageKey);
    expect(cover?.frames.find((f) => f.kind === 'photo')).toMatchObject({ imageKey: 'i1' });
  });

  it('coverImageKeyOf prefers book, then journal, then the first photo', () => {
    const base = [fp('f2', '20270103'), img('i1'), img('i2'), img('i3'), photos('p2', 'f2', 'a', ['i1', 'i2'])];
    const book = (b: Partial<JournalBookModel>): JournalBookModel => ({ ...new JournalBookModel(), ...b });
    const withCover = materialize([journal({ coverImageKey: 'i2' }), ...base]);
    expect(coverImageKeyOf(withCover, 'j1', book({ coverImageKey: 'i3' }))).toBe('i3');
    expect(coverImageKeyOf(withCover, 'j1', book({}))).toBe('i2');
    expect(coverImageKeyOf(withCover, 'j1', book({ coverImageKey: 'gone' }))).toBe('i2');
    const gone = materialize([journal({ coverImageKey: 'gone' }), ...base]);
    expect(coverImageKeyOf(gone, 'j1', book({}))).toBe('i1');
  });

  it('layoutBook stats page uses lastPageLabel', () => {
    const closingOf = (jf: Record<string, unknown>): string => {
      const stats = layoutBook(input([journal(jf), fp('f1', '20270102')])).pages.find((p) => p.role === 'stats');
      return (stats?.frames.filter((f) => f.kind === 'text').map((f) => (f as { html: string }).html) ?? []).join('');
    };
    const withLabel = closingOf({ lastPageLabel: '© 2027' });
    expect(withLabel).toContain('© 2027');
    expect(withLabel).not.toContain('Gemacht mit Kring');
    expect(withLabel).toContain('Karten: NASA GIBS');
    expect(closingOf({ lastPageLabel: '' })).toContain('Gemacht mit Kring');
    const escaped = closingOf({ lastPageLabel: '<b>x</b> 🐧' });
    expect(escaped).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(escaped).not.toContain('🐧');
  });

  it('layoutBook carries the journal coverLabel', () => {
    expect(layoutBook(input([journal({ coverLabel: 'Sommer 2027' }), fp('f1', '20270102')])).coverLabel).toBe('Sommer 2027');
    expect(layoutBook(input([journal(), fp('f1', '20270102')])).coverLabel).toBe('');
  });

  it('a short override page is re-laid out without empty slots', () => {
    const changes = [journal(), fp('f1', '20270102'), img('i1'), img('i2'), img('i3'), img('i4'), photos('p1', 'f1', 'a', ['i1', 'i2', 'i3', 'i4'])];
    const full = (pages: BookPage[]) => pages.filter((p) => p.role === 'photos')
      .every((p) => p.template !== undefined && p.frames.length === templateBoxes(p.template, 3).length);
    // the hero (i1) leaves the hand-set hero-3 page with three photos
    const heroCut = layoutBook(input(changes, { albums: { p1: { pages: [{ template: 'hero-3', imageKeys: ['i1', 'i2', 'i3', 'i4'] }] } } })).pages;
    expect(full(heroCut)).toBe(true);
    expect(photoKeys(heroCut.filter((p) => p.role === 'photos'))).toEqual(['i2', 'i3', 'i4']);
    expect(heroCut.find((p) => p.role === 'photos')?.template).toBe('hero-2');
    // a hidden photo leaves a two-landscape page with one
    const hidden = layoutBook(input(changes, {
      hiddenImageKeys: ['i3'],
      albums: { p1: { pages: [{ template: 'two-landscape', imageKeys: ['i2', 'i3'] }, { template: 'full', imageKeys: ['i4'] }] } },
    })).pages;
    expect(full(hidden)).toBe(true);
    expect(hidden.filter((p) => p.role === 'photos').map((p) => [p.template, photoKeys([p])])).toEqual([['full', ['i2']], ['full', ['i4']]]);
  });

  it('warnings: missing print photo, below 300, below 200', () => {
    const { pages, warnings } = layoutBook(input([
      journal(),
      fp('f1', '20270102'), img('i1'), photos('p1', 'f1', 'a', ['i1']),
      fp('f2', '20270103'), img('i2'), photos('p2', 'f2', 'a', ['i2']),
      fp('f3', '20270104'), img('i3'), photos('p3', 'f3', 'a', ['i3']),
      fp('f4', '20270105'), img('i4', 2048, 1536), photos('p4', 'f4', 'a', ['i4']),
    ], { prints: { i1: { width: 4032, height: 3024 }, i2: { width: 3000, height: 2000 }, i3: { width: 2000, height: 1500 } } }));
    const heroIndex = (key: string) => pages.findIndex((p) => p.role === 'hero' && p.footprintKey === key);
    expect(warnings).toEqual([
      { pageIndex: heroIndex('f2'), imageKey: 'i2', level: 'poor', dpi: 235 },
      { pageIndex: heroIndex('f3'), imageKey: 'i3', level: 'veryPoor', dpi: 168 },
      { pageIndex: heroIndex('f4'), imageKey: 'i4', level: 'missing', dpi: 172 },
    ]);
  });
});

describe('video sections', () => {
  const photoFrames = (pages: BookPage[]) => pages.flatMap((p) => p.frames).flatMap((f) => (f.kind === 'photo' ? [f] : []));

  it('lays out the posters as photo frames with video: true, the caption as a text frame before them', () => {
    const { pages } = layoutBook(input([
      journal(), fp('f1', '20270102'), img('i1'), clip('v1'), clip('v2'),
      photos('p1', 'f1', 'a', ['i1']), video('vb', 'f1', 'b', ['v1', 'v2'], '<p>Pinguine</p>'),
    ]));
    const own = ofFootprint(pages, 'f1');
    const textIdx = own.findIndex((p) => texts(p, 'body').includes('Pinguine'));
    const firstVideoIdx = own.findIndex((p) => photoFrames([p]).some((f) => f.video));
    expect(textIdx).toBeGreaterThan(0);
    expect(textIdx).toBeLessThan(firstVideoIdx);
    const frames = photoFrames(own).filter((f) => f.video);
    expect(frames.map((f) => f.imageKey)).toEqual(['v1', 'v2']);
    expect(frames.every((f) => f.video === true)).toBe(true);
    expect(photoFrames(own).filter((f) => f.imageKey === 'i1').every((f) => f.video === undefined)).toBe(true);
  });

  it('leaves a hidden clip out', () => {
    const { pages } = layoutBook(input([
      journal(), fp('f1', '20270102'), clip('v1'), clip('v2'), video('vb', 'f1', 'a', ['v1', 'v2']),
    ], { hiddenImageKeys: ['v2'] }));
    expect(photoKeys(ofFootprint(pages, 'f1'))).toEqual(['v1']);
  });

  it('is no cover, hero or print candidate (the PDF prints its 2048 poster)', () => {
    const state = materialize([journal(), fp('f1', '20270102'), clip('v1'), video('vb', 'f1', 'a', ['v1'])]);
    const book = new JournalBookModel();
    expect(coverImageKeyOf(state, 'j1', book)).toBeUndefined();
    expect(bookPrintCandidates(state, 'j1', book, 'bruno')).toEqual([]);
    const { pages } = layoutBook(input([journal(), fp('f1', '20270102'), clip('v1'), video('vb', 'f1', 'a', ['v1'])]));
    expect(ofFootprint(pages, 'f1').some((p) => p.role === 'hero')).toBe(false);
  });
});

describe('playSymbolOf', () => {
  it('is a 12 mm circle 4 mm inside the bottom-left of the trimmed page, also for a bleed frame', () => {
    const s = playSymbolOf({ x: -3, y: -3, w: 303, h: 216 });
    expect([s.cx, s.cy, s.r]).toEqual([10, 200, 6]);
    const t = playSymbolOf({ x: 20, y: 30, w: 100, h: 80 });
    expect([t.cx, t.cy]).toEqual([30, 100]);
    expect(t.triangle).toHaveLength(3);
  });
});

describe('cover warning', () => {
  it('the cover front photo is checked like a page photo, as pageIndex COVER_PAGE_INDEX', () => {
    const changes = [journal(), fp('f1', '20270102'), img('i1'), photos('p1', 'f1', 'a', ['i1'])];
    const print = { ...new JournalBookModel().print, cover: 'softcover' as const, bleedMm: 3, spineMm: 10 };
    const prints = { i1: { width: 3000, height: 2000 } };
    const { warnings } = layoutBook(input(changes, { print, prints }));
    const cover = warnings.find((w) => w.pageIndex === COVER_PAGE_INDEX);
    // front photo 300 × 216 mm (297 + bleed, 210 + 2 × bleed) from 3000 × 2000 px: fill by height → 2000 px / 8.5 in
    expect(cover).toEqual({ pageIndex: -1, imageKey: 'i1', level: 'poor', dpi: 235 });
    expect(layoutBook(input(changes, { prints })).warnings.some((w) => w.pageIndex === COVER_PAGE_INDEX)).toBe(false); // no cover ordered
    expect(layoutBook(input(changes, { print })).warnings.find((w) => w.pageIndex === COVER_PAGE_INDEX)?.level).toBe('missing');
  });
});

describe('localViewDateTime', () => {
  it('shows an ISO instant in local time, not UTC', () => {
    const iso = '2026-10-25T23:30:00.000Z';
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, '0');
    expect(localViewDateTime(iso)).toBe(`${d.getDate()}.${d.getMonth() + 1}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`);
    expect(localViewDateTime('garbage')).toBe('');
    expect(localViewDateTime(undefined)).toBe('');
  });
});

describe('coverLayout', () => {
  it("coverLayout is undefined for 'none' and 2 × (297 + bleed) + spine + 2 × wrap wide otherwise", () => {
    const book = (print: Partial<JournalBookModel['print']>): JournalBookModel =>
      ({ ...new JournalBookModel(), print: { ...new JournalBookModel().print, ...print } });
    expect(coverLayout(book({ cover: 'none' }), 'T', 'P', 'i1')).toBeUndefined();
    const soft = coverLayout(book({ cover: 'softcover', bleedMm: 3, spineMm: 10 }), 'Antarktis', '1.1.2027', 'i1');
    expect(soft?.width).toBe(2 * (297 + 3) + 10);
    expect(soft?.height).toBe(210 + 2 * 3);
    expect(soft?.frames.find((f) => f.kind === 'photo')).toMatchObject({ imageKey: 'i1', box: { x: 3 + 297 + 10, y: 0, w: 297 + 3, h: 216 } });
    expect(soft?.frames.find((f) => f.kind === 'map')).toMatchObject({ file: 'book-map-back.jpg' });
    expect(soft?.frames.some((f) => f.kind === 'text' && f.rotate === 90)).toBe(true);
    const hard = coverLayout(book({ cover: 'hardcover', bleedMm: 3, spineMm: 4, wrapMm: 15 }), 'A', 'B', undefined);
    expect(hard?.width).toBe(2 * (297 + 3) + 4 + 2 * 15);
    expect(hard?.height).toBe(210 + 2 * (3 + 15));
    expect(hard?.frames.some((f) => f.kind === 'photo')).toBe(false);
    expect(hard?.frames.some((f) => f.kind === 'text' && f.rotate === 90)).toBe(false); // spine < 6 mm: no spine title
    const noBleed = coverLayout({ ...book({ cover: 'softcover' }), print: { pageMultiple: 4, iccProfile: 'fogra39', cover: 'softcover' } as JournalBookModel['print'] }, 'A', 'B', undefined);
    expect(noBleed?.width).toBe(2 * (297 + 3)); // bleed defaults to 3 mm, as in layoutBook
  });
});

describe('coverLayout label', () => {
  it('coverLayout prints the cover label under the title on the front; none when empty', () => {
    const book = { ...new JournalBookModel(), print: { bleedMm: 3, pageMultiple: 4, iccProfile: 'fogra39', cover: 'softcover', spineMm: 8 } } as JournalBookModel;
    const texts = (label: string) => coverLayout(book, 'T', 'P', undefined, label)?.frames.filter((f) => f.kind === 'text').map((f) => (f as { html: string }).html) ?? [];
    expect(texts('<i>Sommer</i> 🐧').some((h) => h === '<p>&lt;i&gt;Sommer&lt;/i&gt;</p>')).toBe(true);
    expect(texts('').length).toBe(texts('x').length - 1);
    expect(coverLayout(book, 'T', 'P', undefined)?.frames.filter((f) => f.kind === 'text').length).toBe(texts('').length);
  });
});

describe('stripEmoji', () => {
  it('stripEmoji removes pictographs and keeps umlauts, «», –, °', () => {
    expect(stripEmoji('Grüezi 🐧 «Pinguine» – 3 °C 👍🏽 🇨🇭')).toBe('Grüezi «Pinguine» – 3 °C');
    expect(stripEmoji('Ölfeld ❤️ Ära 👨‍👩‍👧 ß 1️⃣')).toBe('Ölfeld Ära ß 1');
    expect(stripEmoji('© swisstopo, 54° 48′ S')).toBe('© swisstopo, 54° 48′ S');
    // ↔ and ☀ are in the print fonts (Plex Serif, Inter Tight): kept; ✈ is in neither
    expect(stripEmoji('Zürich ↔ Ushuaia ☀️ ✈️')).toBe('Zürich ↔ Ushuaia ☀');
  });
});

describe('bookPrintCandidates', () => {
  const build = (extra: JournalChange[] = []) => materialize([
    journal(), fp('f1', '20270102'), fp('f2', '20270103'), fp('d', '20270104', { publishState: 'draft' }),
    img('i1'), img('i2'), img('i3'), img('i4'), img('i5'),
    photos('s1', 'f1', 'a', ['i1', 'i2']), photos('s2', 'f2', 'a', ['i3', 'i2']), photos('s3', 'd', 'a', ['i4']),
    ...extra,
  ]);
  const keys = (list: { key: string }[]) => list.map((i) => i.key);
  const book = (b: Partial<JournalBookModel> = {}) => ({ ...new JournalBookModel(), ...b });

  it('takes the images of published footprints, each once, in footprint order (drafts and unplaced images are left out)', () => {
    expect(keys(bookPrintCandidates(build(), 'j1', book(), 'bruno'))).toEqual(['i1', 'i2', 'i3']);
  });
  it('skips hidden images but keeps a hidden cover', () => {
    expect(keys(bookPrintCandidates(build(), 'j1', book({ hiddenImageKeys: ['i2', 'i1'], coverImageKey: 'i1' }), 'bruno'))).toEqual(['i1', 'i3']);
  });
  it('skips images already in prints', () => {
    expect(keys(bookPrintCandidates(build(), 'j1', book({ prints: { i1: { width: 3000, height: 2000 } } }), 'bruno'))).toEqual(['i2', 'i3']);
  });
  it('only returns the own photos (the other author exports theirs)', () => {
    const state = materialize([journal(), fp('f1', '20270102'), img('i1'), rec('image', 'i2', { journalKey: 'j1', width: 1, height: 1, path2048: 'a', path400: 'b', localIdentifier: 'x' }, 'anna'),
      photos('s1', 'f1', 'a', ['i1', 'i2'])]);
    expect(keys(bookPrintCandidates(state, 'j1', book(), 'anna'))).toEqual(['i2']);
    expect(keys(bookPrintCandidates(state, 'j1', book(), 'bruno'))).toEqual(['i1']);
  });
  it('skips an image without a Photos identifier', () => {
    const state = materialize([journal(), fp('f1', '20270102'), rec('image', 'i1', { journalKey: 'j1', width: 1, height: 1, path2048: 'a', path400: 'b', localIdentifier: '' }),
      photos('s1', 'f1', 'a', ['i1'])]);
    expect(bookPrintCandidates(state, 'j1', book(), 'bruno')).toEqual([]);
  });
});

describe('journalPeriod with footprints', () => {
  const fp = (date: string) => ({ date });
  it('falls back to the earliest and latest footprint date', () => {
    expect(journalPeriod({}, [fp('20260120'), fp('20260105'), fp('20260110')])).toBe('5.1.2026 – 20.1.2026');
  });
  it('shows one date when all footprints share it', () => {
    expect(journalPeriod({}, [fp('20260105'), fp('20260105')])).toBe('5.1.2026');
  });
  it('skips undated footprints', () => {
    expect(journalPeriod({}, [fp(''), fp('2026'), fp('20260105')])).toBe('5.1.2026');
    expect(journalPeriod({}, [fp('')])).toBe('');
  });
  it('keeps the journal dates over the footprints, side by side', () => {
    expect(journalPeriod({ startDate: '20260101', endDate: '20260131' }, [fp('20260105'), fp('20260120')])).toBe('1.1.2026 – 31.1.2026');
    expect(journalPeriod({ startDate: '20260101' }, [fp('20260105'), fp('20260120')])).toBe('1.1.2026 – 20.1.2026');
  });
});

describe('journalPeriod', () => {
  it('formats a range, one date when start = end, and nothing when both are empty', () => {
    expect(journalPeriod({ startDate: '20260105', endDate: '20260120' })).toBe('5.1.2026 – 20.1.2026');
    expect(journalPeriod({ startDate: '20260105', endDate: '20260105' })).toBe('5.1.2026');
    expect(journalPeriod({ startDate: '20260105', endDate: '' })).toBe('5.1.2026');
    expect(journalPeriod({ startDate: '', endDate: '20260120' })).toBe('20.1.2026');
    expect(journalPeriod({ startDate: '', endDate: '' })).toBe('');
    expect(journalPeriod({})).toBe('');
  });
});

describe('map and track sections', () => {
  it('the map file of a conflict copy stays within the server limit', () => {
    const copy = conflictCopyKey('123e4567-e89b-12d3-a456-426614174000', '001797000000000-000001-123e4567-e89b-12d3-a456-426614174001');
    expect(mapFileOf(copy.padEnd(120, 'x'))).toMatch(/^[A-Za-z0-9_-]{1,100}\.jpg$/);
    expect(mapFileOf(copy)).toMatch(/^[A-Za-z0-9_-]{1,100}\.jpg$/);
  });

  const line = (points: [number, number][]) => encodeTrack(points.map(([lat, lng], i) => ({ lat, lng, t: i * 60_000 })));
  const track = (key: string, fields: Record<string, unknown> = {}) => rec('track', key, {
    journalKey: 'j1', tripKey: 't1', name: 'Gipfel <Nord>', startedAt: '2027-01-02T08:00:00Z', endedAt: '', distanceM: 12_345, durationS: 60, modes: ['foot', 'train'],
    sections: [{ mode: 'foot', distanceM: 12_345, encoded: line([[47.1, 8.5], [47.2, 8.6]]) }], photos: [], ...fields,
  });
  const trackSection = (key: string, footprintKey: string, order: string, trackKey: string) => rec('section', key, { footprintKey, type: 'track', p_track: { trackKey }, order });
  const mapSection = (key: string, footprintKey: string, order: string, fields: Record<string, unknown> = {}) => rec('section', key, { footprintKey, type: 'map', p_zoom: 12, order, ...fields });
  const at = { latitude: 47.1, longitude: 8.5 };
  const mapsOf = (pages: BookPage[]) => pages.flatMap((p) => p.frames).flatMap((f) => (f.kind === 'map' ? [f.file] : []));

  it('a map section is a page of its own, in the section order', () => {
    const { pages, mapFiles } = layoutBook(input([
      journal(), fp('f1', '20270102', at), text('t1', 'f1', 'a', '<p>eins</p>'), mapSection('m1', 'f1', 'b'), text('t2', 'f1', 'c', '<p>zwei</p>'),
    ]));
    const own = ofFootprint(pages, 'f1');
    expect(own.map((p) => p.role)).toEqual(['opening', 'map', 'text']);
    expect(own[1].blockKey).toBe('m1');
    expect(mapsOf([own[1]])).toEqual(['book-map-m1.jpg']);
    expect(mapFiles).toContain('book-map-m1.jpg');
  });

  it('a map section of a footprint without a position is left out', () => {
    const { pages, mapFiles } = layoutBook(input([journal(), fp('f1', '20270102'), mapSection('m1', 'f1', 'a')]));
    expect(ofFootprint(pages, 'f1').map((p) => p.role)).toEqual(['opening']);
    expect(mapFiles).toEqual([]);
  });

  it('a track section prints its map with name, distance and transport, then its photos', () => {
    const { pages, mapFiles, stats } = layoutBook(input([
      journal(), fp('f1', '20270102'), img('i1'), img('i2'), img('i3'),
      track('trk1', { photos: [{ imageKey: 'i1', lat: 47.1, lng: 8.5, takenAt: 'a' }, { imageKey: 'i2', lat: 47.1, lng: 8.5, takenAt: 'b' }] }),
      trackSection('s1', 'f1', 'a', 'trk1'),
    ]));
    const own = ofFootprint(pages, 'f1');
    expect(own.map((p) => p.role)).toEqual(['opening', 'map', 'photos']);
    expect(mapFiles).toEqual(['book-map-s1.jpg']);
    expect(texts(own[1])).toContain('Gipfel &lt;Nord&gt;');
    expect(texts(own[1])).toContain('12 km');
    expect(texts(own[1])).toContain('zu Fuss, Zug');
    expect(own[2].blockKey).toBe('s1');
    expect(photoKeys(own)).toEqual(['i1', 'i2']);
    expect(stats.photos).toBe(2);
  });

  it('a track photo that an album of the footprint prints already is not printed twice', () => {
    const { pages } = layoutBook(input([
      journal(), fp('f1', '20270102'), img('i1'), img('i2'), img('i3'),
      track('trk1', { photos: ['i1', 'i3'].map((imageKey) => ({ imageKey, lat: 47.1, lng: 8.5, takenAt: imageKey })) }),
      trackSection('s1', 'f1', 'a', 'trk1'), photos('p1', 'f1', 'b', ['i1', 'i2']),
    ]));
    expect(photoKeys(pages).sort()).toEqual(['i1', 'i2', 'i3']);
  });

  it('a track that is missing, or has no line to draw, prints no map', () => {
    const { pages } = layoutBook(input([
      journal(), fp('f1', '20270102'), trackSection('s1', 'f1', 'a', 'gone'),
      track('trk2', { sections: [{ mode: 'foot', distanceM: 0, encoded: '' }] }), trackSection('s2', 'f1', 'b', 'trk2'),
    ]));
    expect(ofFootprint(pages, 'f1').map((p) => p.role)).toEqual(['opening']);
  });

  it("the track's photos are print candidates", () => {
    const { state } = input([
      journal(), fp('f1', '20270102'), img('i1'), track('trk1', { photos: [{ imageKey: 'i1', lat: 1, lng: 1, takenAt: '' }] }), trackSection('s1', 'f1', 'a', 'trk1'),
    ]);
    expect(bookPrintCandidates(state, 'j1', new JournalBookModel(), 'bruno').map((i) => i.key)).toEqual(['i1']);
  });

  it('bookMapPlan: a track draws its recorded lines without joining the sections', () => {
    const i = input([
      journal(), fp('f1', '20270102'), trackSection('s1', 'f1', 'a', 'trk1'),
      track('trk1', { sections: [
        { mode: 'foot', distanceM: 1, encoded: line([[47.1, 8.5], [47.2, 8.6]]) }, { mode: 'train', distanceM: 1, encoded: line([[47.5, 8.9], [47.6, 9]]) },
      ] }),
    ]);
    const [plan] = bookMapPlan(i.state, 'j1', i.book, layoutBook(i));
    expect(plan.file).toBe('book-map-s1.jpg');
    expect(plan.lines).toEqual([[[8.5, 47.1], [8.6, 47.2]], [[8.9, 47.5], [9, 47.6]]]);
    expect(plan.fit).toEqual(plan.lines?.flat());
    expect(plan.detail).toBe(true);
  });

  it('bookMapPlan: a map section shows the footprint at its zoom, with the route only when chosen', () => {
    const i = input([
      journal(), fp('f1', '20270102', at), fp('f2', '20270103', { latitude: 47.3, longitude: 8.9 }),
      mapSection('m1', 'f2', 'a'), mapSection('m2', 'f2', 'b', { p_showRoute: true, p_zoom: 10 }),
    ]);
    const plans = bookMapPlan(i.state, 'j1', i.book, layoutBook(i));
    const m1 = plans.find((p) => p.file === 'book-map-m1.jpg');
    const m2 = plans.find((p) => p.file === 'book-map-m2.jpg');
    expect(m1?.stops).toEqual([{ lng: 8.9, lat: 47.3, n: 2 }]);
    expect(m1?.lines).toEqual([]);
    expect(m2?.lines?.length).toBe(1);
    const width = (p: typeof m1) => Math.max(...(p?.fit ?? []).map(([lng]) => lng)) - Math.min(...(p?.fit ?? []).map(([lng]) => lng));
    expect(width(m2)).toBeCloseTo(4 * width(m1), 6); // two zoom levels further out
  });

  it('bookMapPlan: the overview and the stretches keep their plan', () => {
    const i = input([journal(), fp('f1', '20270102', at), fp('f2', '20270103', { latitude: 47.3, longitude: 8.9 })]);
    const plans = bookMapPlan(i.state, 'j1', i.book, layoutBook(i));
    expect(plans.map((p) => [p.file, p.detail])).toEqual([['book-map-overview.jpg', undefined], ['book-map-f2.jpg', undefined]]);
  });

  it('bookMapPlan: the overview carries the trip plan as [lng, lat] (1.234), the stretches do not', () => {
    const plan = [
      { key: 's1', placeName: 'A', latitude: 47.1, longitude: 8.5, startDate: '20270101' },
      { key: 's2', placeName: 'B', latitude: 47.3, longitude: 8.9, startDate: '20270103' },
    ];
    const i = input([journal({ plan }), fp('f1', '20270102', at), fp('f2', '20270103', { latitude: 47.3, longitude: 8.9 })]);
    const plans = bookMapPlan(i.state, 'j1', i.book, layoutBook(i));
    expect(plans.find((p) => p.file === 'book-map-overview.jpg')?.plan).toEqual([[8.5, 47.1], [8.9, 47.3]]);
    expect(plans.find((p) => p.file === 'book-map-f2.jpg')?.plan).toBeUndefined();
  });

  it('bookMapPlan: a journal without a plan draws none', () => {
    const i = input([journal(), fp('f1', '20270102', at)]);
    expect(bookMapPlan(i.state, 'j1', i.book, layoutBook(i))[0].plan).toBeUndefined();
  });
});

describe('detailMapLayers', () => {
  const base = [GIBS_BLUE_MARBLE];
  it('adds swisstopo for a map within Switzerland, once', () => {
    const layers = detailMapLayers(base, [[8.5, 47.1], [8.6, 47.2]]);
    expect(layers.map((l) => l.attribution)).toEqual(['Imagery: NASA GIBS', '© swisstopo']);
  });
  it('leaves the layers elsewhere, and without positions', () => {
    expect(detailMapLayers(base, [[-60, -62], [8.5, 47.1]])).toBe(base);
    expect(detailMapLayers(base, [])).toBe(base);
  });
});
