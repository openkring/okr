import { ColorIonic, TimelineConfig, TimelineLabelLayout, TimelineTextSize } from '@okr/shared-models';

import { staggerLevels, timelinePositions, yearTicks } from './timeline-layout.util';

/** Below this host width `angled` falls back to `stagger` and the vertical cards collapse to one column (spec §6.6). */
export const TIMELINE_NARROW_PX = 600;

/** Font sizes of the date line; `s` is the legacy 0.85rem. */
export const TIMELINE_DATE_SIZES: Record<TimelineTextSize, string> = { s: '0.85rem', m: '1rem', l: '1.2rem' };
/** Font sizes of the title, relative to the card text; `m` is the legacy (inherited) size. */
export const TIMELINE_TITLE_SIZES: Record<TimelineTextSize, string> = { s: '0.85em', m: '1em', l: '1.25em' };

/**
 * Horizontal geometry in px per drawing (spec §6.6).
 * `inset`: room left of the first anchor; `tail`: room right of the last anchor;
 * `anchor`: where the dot sits inside the label box; `minGap`: smallest distance between two anchors.
 */
export interface TimelineGeometry { inset: number; anchor: number; tail: number; minGap: number; width: number }

export const TIMELINE_GEOMETRY: Record<TimelineLabelLayout | 'cards', TimelineGeometry> = {
  /** legacy look: 200px labels, text starts at the dot, 24px apart */
  row:     { inset: 5,  anchor: 5,  tail: 195, minGap: 224, width: 200 },
  /** centred labels on alternating heights; same-level neighbours are 2 × minGap apart */
  stagger: { inset: 90, anchor: 90, tail: 90,  minGap: 110, width: 180 },
  /** one-line labels rotated by −40°; 200px of text rises ~130px and reaches ~155px to the right */
  angled:  { inset: 8,  anchor: 0,  tail: 160, minGap: 56,  width: 200 },
  /** cards alternate above / below the axis */
  cards:   { inset: 90, anchor: 90, tail: 90,  minGap: 120, width: 180 },
};

/** Base vertical distance (px) that one proportional step adds between two items of a vertical timeline. */
export const TIMELINE_VERTICAL_STEP = 48;

/** The Ionic name of a stored colour (`ColorIonic` is numeric: `var(--ion-color-0)` would match nothing); unknown values draw `medium`. */
export function timelineColorName(color: ColorIonic | undefined): string {
  const name = color === undefined ? undefined : ColorIonic[color];
  return typeof name === 'string' ? name.toLowerCase() : 'medium';
}

export type TimelineLinkKind = 'route' | 'external' | '';

/** In-app path ('/…', not '//…') → router; http(s) url → new tab; anything else is not linked. */
export function timelineLinkKind(link: string | undefined): TimelineLinkKind {
  const l = (link ?? '').trim();
  if (l.startsWith('/') && !l.startsWith('//')) return 'route';
  if (/^https?:\/\/\S+$/i.test(l)) return 'external';
  return '';
}

/** Where one item is drawn. Horizontal: `left`/`level`; vertical: `extraGap`/`ticksBefore`. */
export interface TimelineViewSlot {
  /** px from the track's left edge to the label box (horizontal) */
  left: number;
  /** stagger height (0–2) or, for cards, 0 = above and 1 = below the axis */
  level: number;
  /** extra px above the item beyond the base gap (vertical, proportional only) */
  extraGap: number;
  /** years whose tick lies between the previous item and this one (vertical) */
  ticksBefore: number[];
}

export interface TimelineView {
  cards: boolean;
  vertical: boolean;
  /** the label layout actually drawn (angled falls back to stagger when narrow) */
  layout: TimelineLabelLayout;
  /** vertical cards in one column with the axis left */
  singleColumn: boolean;
  /** horizontal track width in px */
  trackWidth: number;
  slots: TimelineViewSlot[];
  /** horizontal year ticks, px from the track's left edge */
  ticks: { year: number; x: number }[];
}

/**
 * Pure layout of a timeline for a given host width: which look is drawn and where every item sits.
 * `dates` must be in item order (ascending, invalid dates last), as `timelineItems` returns them.
 */
export function timelineView(config: TimelineConfig, dates: readonly string[], width: number): TimelineView {
  const narrow = width > 0 && width < TIMELINE_NARROW_PX;
  const cards = config.source === 'entries';
  const vertical = config.orientation === 'vertical';
  const layout: TimelineLabelLayout = narrow && config.labelLayout === 'angled' ? 'stagger' : config.labelLayout;
  const showTicks = config.yearTicks && config.spacing === 'proportional';
  const n = dates.length;

  if (vertical) {
    const proportional = config.spacing === 'proportional' && n > 1;
    const positions = proportional ? timelinePositions(dates, 'proportional', (n - 1) * TIMELINE_VERTICAL_STEP, 0) : dates.map(() => 0);
    const slots: TimelineViewSlot[] = dates.map((_, i) => ({
      left: 0,
      level: cards ? i % 2 : 0,
      extraGap: i > 0 ? Math.round(positions[i] - positions[i - 1]) : 0,
      ticksBefore: [],
    }));
    if (showTicks && proportional) {
      for (const t of yearTicks(dates, positions)) {
        const i = positions.findIndex((p, k) => k > 0 && p >= t.offset);
        if (i > 0) slots[i].ticksBefore.push(t.year);
      }
    }
    return { cards, vertical, layout, singleColumn: cards && narrow, trackWidth: 0, slots, ticks: [] };
  }

  const g = TIMELINE_GEOMETRY[cards ? 'cards' : layout];
  // the legacy row with even spacing packs the labels 224px apart, as before 1.211
  const packed = !cards && layout === 'row' && config.spacing === 'even';
  const length = packed ? 0 : Math.max(0, width - g.inset - g.tail);
  const positions = timelinePositions(dates, config.spacing, length, g.minGap);
  const levels = cards
    ? positions.map((_, i) => i % 2)
    : layout === 'stagger' ? staggerLevels(positions, g.width, 3) : positions.map(() => 0);
  const slots = positions.map((p, i) => ({ left: Math.round(g.inset + p - g.anchor), level: levels[i], extraGap: 0, ticksBefore: [] }));
  const axis = positions.length > 0 ? positions[positions.length - 1] : 0;
  const ticks = showTicks ? yearTicks(dates, positions).map((t) => ({ year: t.year, x: Math.round(g.inset + t.offset) })) : [];
  return { cards, vertical, layout, singleColumn: false, trackWidth: Math.round(g.inset + axis + g.tail), slots, ticks };
}
