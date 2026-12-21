import { JournalBookModel } from '@okr/shared-models';

import { coverLayout } from './journal-book-cover.util';
import { Box } from './journal-book-layout.util';
import { LngLat } from './journal-book-map.util';
import { BookLayout, MAP_BACK, MAP_OVERVIEW, mapFileOf, trackLinesOf } from './journal-book.util';
import { flyoverInputOf, flyoverTimeline } from './journal-flyover.util';
import { LegIcon, legIconsOf } from './journal-transport-icon.util';
import { SWITZERLAND, swisstopoSource } from './journal-map-area.util';
import { JournalTileSource } from './journal-map.util';
import { JournalState } from './journal-merge.util';
import { sectionTrackKey } from './journal-section.util';
import { trackOf } from './journal-track.util';
import { FootprintView, imagesOf, journalsOf, publishedFootprintsOf, SectionView } from './journal-view.util';

/**
 * What each book map shows (design §8), for the browser renderer: one entry per file of `layout.mapFiles`, with the
 * frame it fills. Numbers are the book's footprint numbers (1…n over the published footprints in date order).
 * Overview and cover back: the whole route; a stretch: the previous stop and this one, with the flyover's leg path.
 * A map section: its footprint at the section's zoom, with the route when the section shows it; a track section: the
 * recorded lines.
 */
export interface BookMapPlan {
  file: string;
  box: Box;
  route: LngLat[]; // [lng, lat]
  stops: { lng: number; lat: number; n: number }[];
  legPath?: LngLat[];
  /** Section maps: the lines to draw (none = only the stops) in place of `route` / `legPath`. */
  lines?: LngLat[][];
  /** Section maps: the positions the map must show, in place of everything drawn. */
  fit?: LngLat[];
  /** A close-up (section maps): the map may zoom in beyond its imagery, so a short track is not just a dot. */
  detail?: true;
  /** Overview and back cover: the trip plan (1.234), drawn faint under the route; absent without a plan of two stops. */
  plan?: LngLat[];
  /** «Unterwegs mit»: the transport icon halfway along each leg drawn (overview, back cover, a stretch). */
  legIcons?: LegIcon[];
}

/** The width of a section map on screen, for which the author chose the zoom. */
const SCREEN_MAP_PX = 800;
const TILE_PX = 256;
const DEFAULT_ZOOM = 12;

/** The ground a screen map of `zoom` around `center` shows: its west and east edge (the height follows the frame). */
function groundOf(center: LngLat, zoom: unknown): LngLat[] {
  const z = typeof zoom === 'number' && Number.isFinite(zoom) ? Math.max(0, Math.min(18, zoom)) : DEFAULT_ZOOM;
  const half = Math.min(180, (360 * SCREEN_MAP_PX) / (TILE_PX * 2 ** z) / 2);
  return [[center[0] - half, center[1]], [center[0] + half, center[1]]];
}

/** The tiles of a close-up: within Switzerland swisstopo on top, as on the journal's own maps; elsewhere unchanged. */
export function detailMapLayers(layers: JournalTileSource[], fit: LngLat[]): JournalTileSource[] {
  const [west, south, east, north] = SWITZERLAND;
  const swiss = fit.length > 0 && fit.every(([lng, lat]) => lng >= west && lng <= east && lat >= south && lat <= north);
  return swiss ? [...layers, swisstopoSource(undefined, 18, SWITZERLAND)] : layers;
}

export function bookMapPlan(state: JournalState, journalKey: string, book: JournalBookModel, layout: BookLayout): BookMapPlan[] {
  const published = publishedFootprintsOf(state, journalKey);
  const numberOf = new Map(published.map((f, i) => [f.key, i + 1]));
  const positioned = published.filter((f) => f.latitude !== undefined && f.longitude !== undefined);
  const stops = positioned.map((f) => ({ lng: f.longitude as number, lat: f.latitude as number, n: numberOf.get(f.key) ?? 0 }));
  const route = stops.map((s): LngLat => [s.lng, s.lat]);
  const planLine = (journalsOf(state).find((j) => j.key === journalKey)?.plan ?? []).map((s): LngLat => [s.longitude, s.latitude]);

  const boxes = new Map<string, Box>();
  for (const page of layout.pages) for (const f of page.frames) if (f.kind === 'map' && !boxes.has(f.file)) boxes.set(f.file, f.box);
  const back = coverLayout(book, layout.title, layout.period, layout.coverImageKey, layout.coverLabel)?.frames.find((f) => f.kind === 'map');
  if (back) boxes.set(MAP_BACK, back.box);

  const { stops: flyStops, points } = flyoverInputOf(published, imagesOf(state, journalKey), () => '');
  const timeline = flyoverTimeline(flyStops, points);
  const legs = timeline?.legs ?? [];
  const withIcons = (icons: LegIcon[]): { legIcons?: LegIcon[] } => (icons.length > 0 ? { legIcons: icons } : {});

  const sections = new Map(published.flatMap((fp) => fp.sections.map((section): [string, { fp: FootprintView; section: SectionView }] => [mapFileOf(section.key), { fp, section }])));
  const sectionPlan = (file: string, box: Box): BookMapPlan | undefined => {
    const { fp, section } = sections.get(file) ?? {};
    if (!fp || !section) return undefined;
    if (section.type === 'track') {
      const track = trackOf(state, journalKey, sectionTrackKey(section));
      const lines = track ? trackLinesOf(track) : [];
      return lines.length > 0 ? { file, box, route: [], stops: [], lines, fit: lines.flat(), detail: true } : undefined;
    }
    if (section.type !== 'map' || fp.latitude === undefined || fp.longitude === undefined) return undefined;
    const center: LngLat = [fp.longitude, fp.latitude];
    const lines = section.properties['showRoute'] === true ? legs.map((l) => l.path.map(([lng, lat]): LngLat => [lng, lat])) : [];
    return {
      file, box, route: [], stops: [{ lng: center[0], lat: center[1], n: numberOf.get(fp.key) ?? 0 }], lines, fit: groundOf(center, section.properties['zoom']), detail: true,
    };
  };

  const plans: BookMapPlan[] = [];
  for (const file of layout.mapFiles) {
    const box = boxes.get(file);
    if (!box) continue;
    if (file === MAP_OVERVIEW || file === MAP_BACK) {
      if (stops.length > 0) plans.push({ file, box, route, stops, ...(planLine.length > 1 ? { plan: planLine } : {}), ...withIcons(legIconsOf(timeline, 'straight')) });
      continue;
    }
    const section = sectionPlan(file, box);
    if (section) {
      plans.push(section);
      continue;
    }
    const i = legs.findIndex((l) => mapFileOf(l.to.key) === file);
    if (i < 0 || !timeline) continue;
    const leg = legs[i];
    const prev = i === 0 ? timeline.start : legs[i - 1].to;
    const ends = [prev, leg.to].map((s) => ({ lng: s.lng, lat: s.lat, n: numberOf.get(s.key) ?? 0 }));
    plans.push({
      file, box, route: ends.map((s): LngLat => [s.lng, s.lat]), stops: ends, legPath: leg.path.map(([lng, lat]): LngLat => [lng, lat]),
      ...withIcons(legIconsOf({ start: prev, legs: [leg], totalMs: 0 })),
    });
  }
  return plans;
}
