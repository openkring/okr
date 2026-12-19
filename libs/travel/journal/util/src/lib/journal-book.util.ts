import { BookPageOverride, BookTemplate, JournalBookModel, TRANSPORT_MODES, TransportMode } from '@okr/shared-models';
import { convertDateFormatToString, DateFormat, getDayDiff, sunTimesLine } from '@okr/shared-util-core';
import { albumPages, autoLayout, Box, coverGeometry, DPI_OK, DPI_POOR, effectiveDpi, GAP, MARGIN, PAGE_H, PAGE_W, templateBoxes } from './journal-book-layout.util';
import { isVideoImage } from './journal-video.util';
import { flyoverInputOf, flyoverTimeline } from './journal-flyover.util';
import { commentsOf } from './journal-guest.util';
import { footprintReactionCount } from './journal-feedback.util';
import { routeLengthKm } from './journal-map.util';
import { JournalState } from './journal-merge.util';
import { sectionClipKeys, sectionImageKeys, sectionTrackKey } from './journal-section.util';
import { sectionImageKeysIn, trackOf, trackPointsOf, TrackView } from './journal-track.util';
import { FootprintView, ImageView, imagesOf, journalsOf, publishedFootprintsOf, SectionView, weatherLine } from './journal-view.util';

/**
 * Deep copy of a Firestore write payload without `undefined` values (Firestore rejects them). Plain objects and
 * arrays are recursed into; anything else (strings, numbers, FieldValue sentinels such as deleteField() or
 * arrayUnion(), which are class instances) is passed through untouched.
 */
export function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) return value.filter((v) => v !== undefined).map((v) => stripUndefined(v)) as T;
  if (value !== null && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) if (v !== undefined) out[k] = stripUndefined(v);
    return out as T;
  }
  return value;
}

// ---------------------------------------------------------------------------------------------------------------
// The book (design 2026-10-24 «Book structure» 1–7): one pure layout, rendered by the browser preview and the PDF
// function alike. All frames are millimetres in the trim box (origin top-left of the 297 × 210 page); `full` photo
// frames and the overview map reach into the bleed (negative x/y).
//
// Text frames carry HTML. Besides the author's own block HTML, the util emits these classes, which both renderers
// must style: `book-number` (footprint number in the title), `book-author` (author / guest name line),
// `book-likes` («♥ 12»), `book-heading` (heading inside a text frame).

export type TextStyle = 'title' | 'facts' | 'body' | 'author' | 'comment' | 'stats';
export type BookFrame =
  | { kind: 'photo'; box: Box; imageKey: string; fit: 'fill' | 'whole'; video?: true } // video: the poster of a clip, drawn with a play symbol
  | { kind: 'text'; box: Box; html: string; style: TextStyle; rotate?: 90 } // rotate: spine title only (cover)
  | { kind: 'map'; box: Box; file: string }; // 'book-map-<name>.jpg'
export type PageRole = 'title' | 'overview' | 'opening' | 'hero' | 'text' | 'photos' | 'map' | 'comments' | 'stats' | 'blank';
export interface BookPage { role: PageRole; footprintKey?: string; blockKey?: string; template?: BookTemplate; frames: BookFrame[] } // blockKey: the section key
/** pageIndex: the page in BookLayout.pages, or COVER_PAGE_INDEX (-1) for the front photo of the cover sheet. */
export interface BookWarning { pageIndex: number; imageKey: string; level: 'poor' | 'veryPoor' | 'missing'; dpi?: number }
export const COVER_PAGE_INDEX = -1;
/** kmByTransport is keyed by TransportMode, stretches without transport under 'none'. extremeLat is signed. */
export interface BookStats { days: number; footprints: number; km: number; kmByTransport: Record<string, number>; photos: number; extremeLat?: number }
/** Splits html into one chunk per page: the first chunk must fit `first`, every further one `next`. */
export type PaginateText = (html: string, style: TextStyle, first: Box, next: Box) => string[];

/** Every printed word of the book, resolved by the caller (the util has no i18n runtime, ruling R3). */
export interface BookLabels {
  day: string; // 'Tag' → «Tag 3»
  stretch: string; // 'Etappe' → «Etappe: 412 km»
  cumulative: string; // 'Gesamt' → «Gesamt: 1234 km»
  km: string; // 'km'
  photo: string; // 'Foto' → «1 Foto»
  photos: string; // 'Fotos' → «12 Fotos», and the stats line
  weather: string; // 'Wetter'
  transportVia: string; // 'Unterwegs mit'
  noTransport: string; // 'ohne Angabe'
  transport: Record<TransportMode, string>;
  north: string; // compass letters for coordinates: 'N', 'S', 'O', 'W'
  south: string;
  east: string;
  west: string;
  comments: string; // heading of a comments page
  statsTitle: string; // heading of the closing statistics page
  days: string;
  footprints: string;
  totalKm: string;
  southernmost: string; // extreme latitude, south of the equator
  northernmost: string;
  page: string; // 'Seite' — for the renderers' page captions; layoutBook prints no page numbers
  credit: string; // imagery credit line (overview page and closing page)
  colophon: string; // closing line on the statistics page, '' = none
}

export interface BookInput {
  state: JournalState;
  journalKey: string;
  book: JournalBookModel;
  labels: BookLabels;
  authorName: (personKey: string) => string;
  paginate: PaginateText;
}
/** title, period, coverImageKey (resolved default, see coverImageKeyOf) and coverLabel are what coverLayout needs. */
export interface BookLayout {
  pages: BookPage[];
  warnings: BookWarning[];
  stats: BookStats;
  mapFiles: string[];
  title: string;
  period: string;
  coverImageKey?: string;
  coverLabel: string; // the journal's cover label, '' = none
}

/** Bleed when the book document has none (the model's default). */
export const DEFAULT_BLEED_MM = 3;

export const MAP_OVERVIEW = 'book-map-overview.jpg';
export const MAP_BACK = 'book-map-back.jpg';
/**
 * The map file of a footprint's stretch, or of a map or track section (by its section key). Keys are uuids; the long key
 * of a conflict copy is shortened, as the server takes file names of up to 100 characters.
 */
export const mapFileOf = (key: string): string => `book-map-${key.length > 90 ? key.replace(/-/g, '').slice(-90) : key}.jpg`;

const CONTENT_W = PAGE_W - 2 * MARGIN;
const COL_W = (CONTENT_W - GAP) / 2;
const OPENING = {
  title: { x: MARGIN, y: MARGIN, w: COL_W, h: 22 },
  facts: { x: MARGIN, y: MARGIN + 24, w: COL_W, h: 30 },
  stats: { x: MARGIN, y: MARGIN + 56, w: COL_W, h: 26 },
  body: { x: MARGIN, y: MARGIN + 84, w: COL_W, h: PAGE_H - 2 * MARGIN - 84 },
  map: { x: MARGIN + COL_W + GAP, y: MARGIN, w: COL_W, h: PAGE_H - 2 * MARGIN },
};
const TEXT_W = 200;
const TEXT_BOX: Box = { x: (PAGE_W - TEXT_W) / 2, y: MARGIN, w: TEXT_W, h: PAGE_H - 2 * MARGIN };
const MAP_BOX: Box = { x: MARGIN, y: MARGIN, w: CONTENT_W, h: PAGE_H - 2 * MARGIN };
const TRACK_TITLE_H = 18;
const TRACK_TITLE_BOX: Box = { ...MAP_BOX, h: TRACK_TITLE_H };
const TRACK_MAP_BOX: Box = { ...MAP_BOX, y: MARGIN + TRACK_TITLE_H + GAP, h: MAP_BOX.h - TRACK_TITLE_H - GAP };
const CREDIT_BOX: Box = { x: MARGIN, y: PAGE_H - MARGIN - 6, w: CONTENT_W, h: 6 };

// ---------------------------------------------------------------------------------------------------------------
// text helpers

// pictographs, regional indicators (flags), skin tones, tag characters, ZWJ, variation selectors, keycap
const EMOJI = /\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]|[\u{1F3FB}-\u{1F3FF}]|[\u{E0020}-\u{E007F}]|‍|︎|️|⃣/gu;
// pictographic code points the print fonts can draw: ↔ in Plex Serif, ☀ in Inter Tight (the fallback of both renderers)
const KEEP = new Set(['©', '®', '™', '↔', '☀']);

/** Removes emoji and pictographs (the print font has none), keeps letters, punctuation, ©, ®, ™, °, ↔, ☀. */
export function stripEmoji(text: string): string {
  return text.replace(EMOJI, (ch) => (KEEP.has(ch) ? ch : '')).replace(/[ \t]{2,}/g, ' ').trim();
}

/** Escapes plain text for an HTML text frame. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const plain = (text: string): string => escapeHtml(stripEmoji(text));

// a paragraph with nothing to print: only whitespace, &nbsp; or <br>
const EMPTY_PARAGRAPH = /<p(?:\s[^>]*)?>(?:\s|&nbsp;|&#160;|<br\s*\/?>)*<\/p>/gi;

/**
 * An author's block HTML as both renderers get it: emoji removed and empty paragraphs (`<p></p>`, `<p><br></p>`)
 * dropped — the DOM collapses them to nothing while pdfkit would set an empty line, so the util removes them once.
 */
export function bookBlockHtml(html: string): string {
  return stripEmoji(html).replace(EMPTY_PARAGRAPH, '');
}
const para = (html: string, cls?: string): string => (cls ? `<p class="${cls}">${html}</p>` : `<p>${html}</p>`);
const isStoreDate = (d: string | undefined): d is string => !!d && /^\d{8}$/.test(d);

/** A StoreDate as d.M.yyyy, '' when invalid. */
export function bookDate(storeDate: string | undefined): string {
  if (!isStoreDate(storeDate)) return '';
  return `${convertDateFormatToString(storeDate, DateFormat.StoreDate, DateFormat.DDMM, false)}.${storeDate.slice(0, 4)}`;
}

/**
 * The travel period of a journal for its list row: «d.M.yyyy – d.M.yyyy», one date when start = end, '' when
 * nothing is dated. The journal's own start/end date wins; each missing side falls back to the earliest / latest
 * footprint date, like the photo book's title page.
 */
export function journalPeriod(journal: { startDate?: string; endDate?: string }, footprints: readonly { date: string }[] = []): string {
  const dates = footprints.map((f) => f.date).filter(isStoreDate).sort();
  const startDate = isStoreDate(journal.startDate) ? journal.startDate : dates[0];
  const endDate = isStoreDate(journal.endDate) ? journal.endDate : dates[dates.length - 1];
  const start = bookDate(startDate);
  const end = bookDate(endDate);
  if (!start || !end || startDate === endDate) return start || end;
  return `${start} – ${end}`;
}

/** Degrees and whole minutes with a compass letter: 54° 48′ S. */
export function degMin(value: number, positive: string, negative: string): string {
  const abs = Math.abs(value);
  let deg = Math.floor(abs);
  let min = Math.round((abs - deg) * 60);
  if (min === 60) {
    deg += 1;
    min = 0;
  }
  return `${deg}° ${min}′ ${value < 0 ? negative : positive}`;
}

const text = (box: Box, html: string, style: TextStyle): BookFrame => ({ kind: 'text', box, html, style });

// ---------------------------------------------------------------------------------------------------------------
// stretches and statistics

interface Stretch { km: number; transport?: TransportMode }

/** The stretch that ends at each positioned footprint (the flyover's legs, published footprints only). */
function stretchesOf(footprints: FootprintView[], images: Map<string, ImageView>): Map<string, Stretch> {
  const { stops, points } = flyoverInputOf(footprints, images, () => '');
  const out = new Map<string, Stretch>();
  for (const leg of flyoverTimeline(stops, points)?.legs ?? []) {
    // flyover paths are [lng, lat], routeLengthKm wants [lat, lng]
    out.set(leg.to.key, { km: routeLengthKm(leg.path.map(([lng, lat]) => [lat, lng] as [number, number])), transport: leg.transport });
  }
  return out;
}

/** The latitude farthest from the equator, signed. */
function extremeLatOf(footprints: FootprintView[]): number | undefined {
  let best: number | undefined;
  for (const f of footprints) if (f.latitude !== undefined && (best === undefined || Math.abs(f.latitude) > Math.abs(best))) best = f.latitude;
  return best;
}

function statsHtml(stats: BookStats, labels: BookLabels): string {
  const km = escapeHtml(labels.km);
  const lines = [
    para(escapeHtml(labels.statsTitle), 'book-heading'),
    para(`${escapeHtml(labels.days)}: ${stats.days}`),
    para(`${escapeHtml(labels.footprints)}: ${stats.footprints}`),
    para(`${escapeHtml(labels.totalKm)}: ${stats.km} ${km}`),
  ];
  const modes: (TransportMode | 'none')[] = [...TRANSPORT_MODES.filter((m) => m in stats.kmByTransport), ...('none' in stats.kmByTransport ? ['none' as const] : [])];
  if (modes.length > 0) {
    lines.push(para(escapeHtml(labels.transportVia), 'book-heading'));
    for (const m of modes) {
      const name = m === 'none' ? labels.noTransport : labels.transport[m];
      lines.push(para(`${escapeHtml(name)}: ${stats.kmByTransport[m]} ${km}`));
    }
  }
  lines.push(para(`${escapeHtml(labels.photos)}: ${stats.photos}`));
  if (stats.extremeLat !== undefined) {
    const label = stats.extremeLat < 0 ? labels.southernmost : labels.northernmost;
    lines.push(para(`${escapeHtml(label)}: ${degMin(stats.extremeLat, labels.north, labels.south)}`));
  }
  return lines.join('');
}

// ---------------------------------------------------------------------------------------------------------------
// footprint pages

interface Ctx {
  input: BookInput;
  images: Map<string, ImageView>;
  hidden: Set<string>;
  whole: Set<string>;
  bleed: number;
}

const photoFrame = (ctx: Ctx, box: Box, imageKey: string): BookFrame => {
  const image = ctx.images.get(imageKey);
  return { kind: 'photo', box, imageKey, fit: ctx.whole.has(imageKey) ? 'whole' : 'fill', ...(image && isVideoImage(image) ? { video: true as const } : {}) };
};

/** The play symbol of a video poster frame (mm): a 12 mm circle, 4 mm in from the bottom-left corner of the trimmed page. */
export const PLAY_SYMBOL_MM = 12;
export const PLAY_SYMBOL_INSET_MM = 4;
export function playSymbolOf(box: Box): { cx: number; cy: number; r: number; triangle: [number, number][] } {
  const r = PLAY_SYMBOL_MM / 2;
  const cx = Math.max(box.x, 0) + PLAY_SYMBOL_INSET_MM + r;
  const cy = Math.min(box.y + box.h, PAGE_H) - PLAY_SYMBOL_INSET_MM - r;
  const t = r * 0.45; // the triangle's half height; its centroid sits on the circle's centre
  return { cx, cy, r, triangle: [[cx - t * 0.6, cy - t], [cx - t * 0.6, cy + t], [cx + t * 1.2, cy]] };
}

function photoPage(ctx: Ctx, fpKey: string, sectionKey: string, template: BookTemplate, keys: string[]): BookPage {
  const boxes = templateBoxes(template, ctx.bleed);
  return { role: 'photos', footprintKey: fpKey, blockKey: sectionKey, template, frames: keys.map((k, i) => photoFrame(ctx, boxes[i], k)) };
}

/**
 * The photo pages of a section's photos (`book.albums` is keyed by the section key). A hand-set page keeps its template only when its photos fill it exactly:
 * photos beyond its slots are laid out automatically after it, and a page left short (hero or hidden photo taken
 * out) is re-picked by the auto-layout for its photos — never an empty slot (ruling R6).
 */
function albumPagesOf(ctx: Ctx, fpKey: string, sectionKey: string, imageKeys: string[], exclude: string | undefined): BookPage[] {
  const imgs = imageKeys.map((k) => ctx.images.get(k)).filter((i): i is ImageView => i !== undefined && i.key !== exclude);
  const override: BookPageOverride[] | undefined = ctx.input.book.albums?.[sectionKey]?.pages;
  const viewsOf = (keys: string[]) => keys.map((k) => ctx.images.get(k)).filter((i): i is ImageView => i !== undefined);
  const auto = (keys: string[]) => autoLayout(viewsOf(keys)).map((q) => photoPage(ctx, fpKey, sectionKey, q.template, q.imageKeys));
  const pages: BookPage[] = [];
  for (const p of albumPages(imgs, override, ctx.hidden)) {
    const slots = templateBoxes(p.template, ctx.bleed).length;
    if (p.imageKeys.length < slots) {
      pages.push(...auto(p.imageKeys));
      continue;
    }
    pages.push(photoPage(ctx, fpKey, sectionKey, p.template, p.imageKeys.slice(0, slots)));
    pages.push(...auto(p.imageKeys.slice(slots)));
  }
  return pages;
}

/**
 * The cover photo (design §5.1): the book's `coverImageKey` when it names an image of the journal, else the
 * journal's own `coverImageKey` (the journal record in the change-log state) when it names an image, else the first
 * visible photo of the first article or album of the first published footprint that has one (a hero is skipped).
 */
export function coverImageKeyOf(state: JournalState, journalKey: string, book: JournalBookModel): string | undefined {
  const images = imagesOf(state, journalKey);
  if (book.coverImageKey && images.has(book.coverImageKey)) return book.coverImageKey;
  const journalCover = journalsOf(state).find((j) => j.key === journalKey)?.coverImageKey;
  if (journalCover && images.has(journalCover)) return journalCover;
  const hidden = new Set(book.hiddenImageKeys ?? []);
  for (const fp of publishedFootprintsOf(state, journalKey)) {
    for (const section of fp.sections) {
      const key = isPhotoSection(section) ? sectionImageKeys(section).find((k) => images.has(k) && !hidden.has(k)) : undefined;
      if (key) return key;
    }
  }
  return undefined;
}

/**
 * The photos this person still has to export from their own Photos library for the book (design §5.6): images of
 * published footprints, not hidden — except the cover, which is always printed — taken by `personKey`, with a
 * Photos identifier, whose print file is not in `book.prints` yet. In footprint order, each image once. Video clips are
 * left out: the export re-reads the original asset as an image, which a video does not give; the PDF prints the clip's
 * 2048 px poster instead.
 */
export function bookPrintCandidates(state: JournalState, journalKey: string, book: JournalBookModel, personKey: string): ImageView[] {
  const images = imagesOf(state, journalKey);
  const hidden = new Set(book.hiddenImageKeys ?? []);
  const prints = book.prints ?? {};
  const cover = coverImageKeyOf(state, journalKey, book);
  const wanted: string[] = [];
  if (cover) wanted.push(cover);
  for (const fp of publishedFootprintsOf(state, journalKey)) {
    for (const section of fp.sections) for (const key of bookPhotoKeys(state, journalKey, section)) if (!hidden.has(key)) wanted.push(key);
  }
  const seen = new Set<string>();
  const result: ImageView[] = [];
  for (const key of wanted) {
    if (seen.has(key)) continue;
    seen.add(key);
    const image = images.get(key);
    if (image && !isVideoImage(image) && image.authorKey === personKey && image.localIdentifier && !prints[key]) result.push(image);
  }
  return result;
}

/** An article or an album: the sections whose photos are laid out as an album (a hero is skipped, ruling R4). */
function isPhotoSection(section: SectionView): boolean {
  return section.type === 'article' || section.type === 'album';
}

/** The photos a section puts in the book: an article's, an album's and a track's photos, a video's clips (as posters); a hero none. */
function bookPhotoKeys(state: JournalState, journalKey: string, section: SectionView): string[] {
  if (section.type === 'video') return sectionClipKeys(section);
  if (section.type === 'track') return sectionImageKeysIn(state, journalKey, section);
  return isPhotoSection(section) ? sectionImageKeys(section) : [];
}

/** The recorded lines of a track as [lng, lat], one per recorded section: the gaps between sections are not joined. */
export function trackLinesOf(track: Pick<TrackView, 'sections'>): [number, number][][] {
  return trackPointsOf(track).map((s) => s.points.map((p): [number, number] => [p.lng, p.lat])).filter((l) => l.length > 1);
}

type Run = { kind: 'text'; sections: SectionView[] } | { kind: 'photos'; section: SectionView; imageKeys: string[] }
  | { kind: 'map'; section: SectionView; track?: TrackView };

/** A run of consecutive texts as one HTML flow; the author's name follows each change of author. */
function runHtml(ctx: Ctx, run: SectionView[]): string {
  let html = '';
  run.forEach((s, i) => {
    html += bookBlockHtml(s.htmlContent);
    const name = run[i + 1]?.authorKey !== s.authorKey ? plain(ctx.input.authorName(s.authorKey)) : '';
    if (name) html += para(name, 'book-author'); // no name, no name line (ruling R13)
  });
  return html;
}

/**
 * Sections grouped into runs: consecutive texts flow together; an article is its text followed by its photos as an
 * album, an album its photos, a video its caption (text) followed by its posters; a hero is skipped (the book has its
 * own hero page). A map section is a map of the footprint, a track section the map of its track followed by its photos
 * (without those another section of the footprint prints). Empty texts, empty photo lists and maps with nothing to
 * draw are dropped.
 */
function runsOf(ctx: Ctx, fp: FootprintView): Run[] {
  const { state, journalKey } = ctx.input;
  const { sections } = fp;
  const placed = new Set(sections.filter((s) => s.type !== 'track').flatMap((s) => bookPhotoKeys(state, journalKey, s)));
  const runs: Run[] = [];
  for (const section of sections) {
    if (section.type === 'hero') continue;
    if (bookBlockHtml(section.htmlContent)) {
      const last = runs[runs.length - 1];
      if (last?.kind === 'text') last.sections.push(section);
      else runs.push({ kind: 'text', sections: [section] });
    }
    if (section.type === 'map' && fp.latitude !== undefined && fp.longitude !== undefined) runs.push({ kind: 'map', section });
    const track = section.type === 'track' ? trackOf(state, journalKey, sectionTrackKey(section)) : undefined;
    if (track && trackLinesOf(track).length > 0) runs.push({ kind: 'map', section, track });
    const imageKeys = bookPhotoKeys(state, journalKey, section).filter((k) => section.type !== 'track' || !placed.has(k));
    if (section.type === 'track') imageKeys.forEach((k) => placed.add(k));
    if (imageKeys.length > 0) runs.push({ kind: 'photos', section, imageKeys });
  }
  return runs;
}

/** A map section's page, or a track's: its name, distance and means of transport above the map. */
function mapPage(ctx: Ctx, fp: FootprintView, run: Extract<Run, { kind: 'map' }>): BookPage {
  const { section, track } = run;
  const map = (box: Box): BookFrame => ({ kind: 'map', box, file: mapFileOf(section.key) });
  const page = { role: 'map' as const, footprintKey: fp.key, blockKey: section.key };
  if (!track) return { ...page, frames: [map(MAP_BOX)] };
  const { labels } = ctx.input;
  const km = track.distanceM > 0 ? `${track.distanceM < 10_000 ? (track.distanceM / 1000).toFixed(1) : Math.round(track.distanceM / 1000)} ${escapeHtml(labels.km)}` : '';
  const modes = track.modes.map((m) => escapeHtml(labels.transport[m] ?? '')).filter((m) => m).join(', ');
  const lines = [plain(track.name), [km, modes].filter((x) => x).join(' · ')].filter((x) => x).map((x) => para(x)).join('');
  return { ...page, frames: [...(lines ? [text(TRACK_TITLE_BOX, lines, 'facts')] : []), map(TRACK_MAP_BOX)] };
}

function commentPages(ctx: Ctx, fp: FootprintView): BookPage[] {
  const { state, book, labels, paginate } = ctx.input;
  const setting = book.footprints?.[fp.key];
  if (!setting?.showComments) return [];
  const chosen = new Set(setting.commentKeys ?? []);
  const comments = commentsOf(state, fp.key).filter((c) => chosen.has(c.key));
  if (comments.length === 0) return [];
  const likes = footprintReactionCount(state, fp.key); // active emoji reactions on any section or image of the footprint
  let html = para(escapeHtml(labels.comments), 'book-heading');
  if (likes > 0) html += para(`♥ ${likes}`, 'book-likes');
  for (const c of comments) {
    html += para(plain(c.text));
    if (plain(c.authorName)) html += para(plain(c.authorName), 'book-author');
  }
  return paginate(html, 'comment', TEXT_BOX, TEXT_BOX)
    .map((chunk): BookPage => ({ role: 'comments', footprintKey: fp.key, frames: [text(TEXT_BOX, chunk, 'comment')] }));
}

interface FootprintFacts { number: number; day?: number; stretch?: Stretch; cumulative: number }

function openingFrames(ctx: Ctx, fp: FootprintView, facts: FootprintFacts, photoCount: number): BookFrame[] {
  const { labels } = ctx.input;
  const km = escapeHtml(labels.km);
  const factLines = [[bookDate(fp.date), fp.time].filter((s) => s).join(', '), plain(fp.placeName)];
  if (fp.latitude !== undefined && fp.longitude !== undefined) {
    factLines.push(`${degMin(fp.latitude, labels.north, labels.south)}, ${degMin(fp.longitude, labels.east, labels.west)}`);
  }
  if (fp.weather) factLines.push(`${escapeHtml(labels.weather)}: ${weatherLine(fp.weather)}`, sunTimesLine(fp.weather));
  const s = facts.stretch;
  const via = s ? ` · ${escapeHtml(labels.transportVia)} ${escapeHtml(s.transport ? labels.transport[s.transport] : labels.noTransport)}` : '';
  const statLines = [
    facts.day !== undefined ? `${escapeHtml(labels.day)} ${facts.day}` : '',
    `${escapeHtml(labels.stretch)}: ${s ? s.km : '–'} ${km}${via}`,
    `${escapeHtml(labels.cumulative)}: ${facts.cumulative} ${km}`,
    photoCount > 0 ? `${photoCount} ${escapeHtml(photoCount === 1 ? labels.photo : labels.photos)}` : '',
  ];
  const lines = (l: string[]) => l.filter((x) => x).map((x) => para(x)).join('');
  return [
    text(OPENING.title, para(`<span class="book-number">${facts.number}</span> ${plain(fp.title)}`), 'title'),
    text(OPENING.facts, lines(factLines), 'facts'),
    text(OPENING.stats, lines(statLines), 'stats'),
  ];
}

/** Opening page, hero, the sections in their order, comments. */
function footprintPages(ctx: Ctx, fp: FootprintView, facts: FootprintFacts): BookPage[] {
  const firstAlbum = fp.sections.find((s) => isPhotoSection(s) && sectionImageKeys(s).length > 0);
  const heroKey = firstAlbum ? sectionImageKeys(firstAlbum).find((k) => ctx.images.has(k) && !ctx.hidden.has(k)) : undefined; // ruling R4
  const body: BookPage[] = [];
  let openingText: string | undefined;
  runsOf(ctx, fp).forEach((run, i) => {
    if (run.kind === 'photos') {
      body.push(...albumPagesOf(ctx, fp.key, run.section.key, run.imageKeys, heroKey));
      return;
    }
    if (run.kind === 'map') {
      body.push(mapPage(ctx, fp, run));
      return;
    }
    const chunks = ctx.input.paginate(runHtml(ctx, run.sections), 'body', i === 0 ? OPENING.body : TEXT_BOX, TEXT_BOX);
    chunks.forEach((chunk, c) => {
      if (i === 0 && c === 0) openingText = chunk; // a leading text starts on the opening page
      else body.push({ role: 'text', footprintKey: fp.key, blockKey: run.sections[0].key, frames: [text(TEXT_BOX, chunk, 'body')] });
    });
  });
  const hero: BookPage[] = heroKey
    ? [{ role: 'hero', footprintKey: fp.key, blockKey: firstAlbum?.key, template: 'full', frames: [photoFrame(ctx, templateBoxes('full', ctx.bleed)[0], heroKey)] }]
    : [];
  const photoCount = [...hero, ...body].reduce((n, p) => n + p.frames.filter((f) => f.kind === 'photo').length, 0);
  const frames = openingFrames(ctx, fp, facts, photoCount);
  if (openingText !== undefined) frames.push(text(OPENING.body, openingText, 'body'));
  if (facts.stretch) frames.push({ kind: 'map', box: OPENING.map, file: mapFileOf(fp.key) });
  return [{ role: 'opening', footprintKey: fp.key, frames }, ...hero, ...body, ...commentPages(ctx, fp)];
}

// ---------------------------------------------------------------------------------------------------------------
// the book

/** A photo frame's warning: 'missing' without print photo (dpi from the image's own size), else below 300 / 200 dpi. */
function photoWarning(ctx: Ctx, pageIndex: number, f: Extract<BookFrame, { kind: 'photo' }>): BookWarning | undefined {
  const print = ctx.input.book.prints?.[f.imageKey];
  const own = ctx.images.get(f.imageKey);
  const px = print ?? (own && own.width > 0 && own.height > 0 ? own : undefined);
  const dpi = px ? Math.round(effectiveDpi(px, f.box, f.fit)) : undefined;
  if (!print) return { pageIndex, imageKey: f.imageKey, level: 'missing', ...(dpi !== undefined ? { dpi } : {}) };
  if (dpi !== undefined && dpi < DPI_POOR) return { pageIndex, imageKey: f.imageKey, level: 'veryPoor', dpi };
  if (dpi !== undefined && dpi < DPI_OK) return { pageIndex, imageKey: f.imageKey, level: 'poor', dpi };
  return undefined;
}

/** The warnings of every photo frame, then the cover's front photo (pageIndex COVER_PAGE_INDEX) when a cover is ordered. */
function warningsOf(pages: BookPage[], ctx: Ctx, coverImageKey: string | undefined): BookWarning[] {
  const warnings: BookWarning[] = [];
  pages.forEach((page, pageIndex) => {
    for (const f of page.frames) {
      const w = f.kind === 'photo' ? photoWarning(ctx, pageIndex, f) : undefined;
      if (w) warnings.push(w);
    }
  });
  const print = ctx.input.book.print;
  if (coverImageKey && print?.cover && print.cover !== 'none') {
    // the same frame as coverLayout's front photo
    const { front } = coverGeometry(ctx.bleed, print.spineMm ?? 0, print.wrapMm ?? 0);
    const w = photoWarning(ctx, COVER_PAGE_INDEX, { kind: 'photo', box: front, imageKey: coverImageKey, fit: 'fill' });
    if (w) warnings.push(w);
  }
  return warnings;
}

export function layoutBook(input: BookInput): BookLayout {
  const { state, journalKey, book, labels } = input;
  const journal = journalsOf(state).find((j) => j.key === journalKey);
  const footprints = publishedFootprintsOf(state, journalKey);
  const images = imagesOf(state, journalKey);
  const ctx: Ctx = { input, images, hidden: new Set(book.hiddenImageKeys ?? []), whole: new Set(book.fitWhole ?? []), bleed: book.print?.bleedMm ?? DEFAULT_BLEED_MM };

  // 2. title page
  const title = stripEmoji(book.title || journal?.title || '');
  const subTitle = stripEmoji(book.subTitle ?? journal?.subTitle ?? '');
  const start = isStoreDate(journal?.startDate) ? journal.startDate : footprints[0]?.date;
  const end = isStoreDate(journal?.endDate) ? journal.endDate : footprints[footprints.length - 1]?.date;
  const period = [bookDate(start), end !== start ? bookDate(end) : ''].filter((s) => s).join(' – ');
  const authorKeys = [...new Set(footprints.flatMap((f) => f.sections.map((s) => s.authorKey)).filter((k) => k))];
  const authors = authorKeys.map((k) => plain(input.authorName(k))).filter((s) => s).join(' · ');
  const titleFrames: BookFrame[] = [text({ x: MARGIN, y: 60, w: CONTENT_W, h: 30 }, para(escapeHtml(title)), 'title')];
  if (subTitle) titleFrames.push(text({ x: MARGIN, y: 92, w: CONTENT_W, h: 14 }, para(escapeHtml(subTitle)), 'facts'));
  if (period) titleFrames.push(text({ x: MARGIN, y: 108, w: CONTENT_W, h: 10 }, para(period), 'facts'));
  if (authors) titleFrames.push(text({ x: MARGIN, y: 122, w: CONTENT_W, h: 10 }, para(authors), 'author'));
  const pages: BookPage[] = [{ role: 'title', frames: titleFrames }];
  const mapFiles: string[] = [];

  // 3. overview map
  if (footprints.some((f) => f.latitude !== undefined && f.longitude !== undefined)) {
    const frames: BookFrame[] = [{ kind: 'map', box: templateBoxes('full', ctx.bleed)[0], file: MAP_OVERVIEW }];
    if (labels.credit) frames.push(text(CREDIT_BOX, para(escapeHtml(labels.credit)), 'facts'));
    pages.push({ role: 'overview', frames });
    mapFiles.push(MAP_OVERVIEW);
  }

  // 4./5. footprints, numbered 1…n
  const stretches = stretchesOf(footprints, images);
  const kmByTransport: Record<string, number> = {};
  let cumulative = 0;
  footprints.forEach((fp, i) => {
    const stretch = stretches.get(fp.key);
    if (stretch) {
      cumulative += stretch.km;
      const k = stretch.transport ?? 'none';
      kmByTransport[k] = (kmByTransport[k] ?? 0) + stretch.km;
      mapFiles.push(mapFileOf(fp.key));
    }
    const day = isStoreDate(start) && isStoreDate(fp.date) ? getDayDiff(start, fp.date) + 1 : undefined;
    const own = footprintPages(ctx, fp, { number: i + 1, day, stretch, cumulative });
    pages.push(...own);
    for (const page of own) if (page.role === 'map') mapFiles.push(...page.frames.flatMap((f) => (f.kind === 'map' ? [f.file] : [])));
  });

  // 6. closing statistics
  const printed = new Set(pages.flatMap((p) => p.frames).flatMap((f) => (f.kind === 'photo' ? [f.imageKey] : [])));
  const stats: BookStats = {
    days: isStoreDate(start) && isStoreDate(end) ? getDayDiff(start, end) + 1 : 0,
    footprints: footprints.length,
    km: cumulative,
    kmByTransport,
    photos: printed.size,
    extremeLat: extremeLatOf(footprints),
  };
  const statsFrames: BookFrame[] = [text({ ...TEXT_BOX, h: TEXT_BOX.h - 14 }, statsHtml(stats, labels), 'stats')];
  const closing = [labels.credit, journal?.lastPageLabel ? journal.lastPageLabel : labels.colophon].map((s) => plain(s)).filter((s) => s).map((s) => para(s)).join('');
  if (closing) statsFrames.push(text({ ...CREDIT_BOX, y: CREDIT_BOX.y - 6, h: 12 }, closing, 'facts'));
  pages.push({ role: 'stats', frames: statsFrames });

  // 7. padding
  const multiple = Math.max(1, Math.floor(book.print?.pageMultiple ?? 4));
  while (pages.length % multiple !== 0) pages.push({ role: 'blank', frames: [] });
  if (book.print?.cover && book.print.cover !== 'none') mapFiles.push(MAP_BACK);

  const coverImageKey = coverImageKeyOf(state, journalKey, book);
  return { pages, warnings: warningsOf(pages, ctx, coverImageKey), stats, mapFiles, title, period, coverImageKey, coverLabel: journal?.coverLabel ?? '' };
}
