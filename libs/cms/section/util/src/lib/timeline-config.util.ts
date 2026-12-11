import {
  CalEventModel,
  ColorIonic,
  TimelineConfig,
  TimelineDateFormat,
  TimelineEntryBlock,
  TimelineEventOverride,
  TimelineTextStyle,
} from '@okr/shared-models';
import { classifyStoreDate, convertDateFormatToString, DateFormat } from '@okr/shared-util-core';

/** One point on the timeline: what happened, when, and optionally a picture of it. */
export interface TimelineEntry {
  okey: string;
  title: string;
  date: string;      // startDate in store format
  imageUrl: string;  // '' renders the entry without an image
}

/** One drawn point of the timeline, from a calendar event (label) or a hand-written entry (card). */
export interface TimelineItem {
  /** event okey or entry id */
  key: string;
  /** StoreDate; may be invalid for hand-written entries */
  date: string;
  title: string;
  subtitle: string;
  text: string;
  image: string;
  imageAlt: string;
  link: string;
  hidden: boolean;
  kind: 'label' | 'card';
}

const coalesceStyle = (style: Partial<TimelineTextStyle> | undefined, fallback: TimelineTextStyle): TimelineTextStyle => ({
  size: style?.size ?? fallback.size,
  color: style?.color ?? fallback.color,
});

/**
 * Firestore reads return raw documents — older sections lack the newer fields. Fills every missing
 * field with the LEGACY look (spec §6.2, left column), so existing sections do not change.
 */
export function withTimelineDefaults(config: Partial<TimelineConfig> | undefined): TimelineConfig {
  return {
    orientation: config?.orientation ?? 'horizontal',
    source: config?.source ?? 'calendar',
    spacing: config?.spacing ?? 'even',
    labelLayout: config?.labelLayout ?? 'row',
    dateFormat: config?.dateFormat ?? 'dayMonth',
    dateStyle: coalesceStyle(config?.dateStyle, { size: 's', color: ColorIonic.Primary }),
    titleStyle: coalesceStyle(config?.titleStyle, { size: 'm', color: ColorIonic.Dark }),
    yearTicks: config?.yearTicks ?? false,
    axisColor: config?.axisColor ?? ColorIonic.Medium,
    entries: config?.entries ?? [],
    eventOverrides: config?.eventOverrides ?? [],
  };
}

/** date-fns patterns not in the DateFormat enum; monthYear is numeric (MM.yyyy) because the formatter has no locale. */
const MONTH_YEAR = 'MM.yyyy' as DateFormat;
const DAY_MONTH_YEAR = 'd.M.yyyy' as DateFormat;

/** True for a complete, plausible StoreDate (yyyyMMdd). */
function isFullDate(date: string): boolean {
  return classifyStoreDate(date) === 'full';
}

/** Formats a StoreDate for the axis; '' for a date that cannot be shown. */
export function formatTimelineDate(date: string, format: TimelineDateFormat): string {
  if (!isFullDate(date)) return '';
  const to = {
    dayMonth: DateFormat.DDMM,
    dayMonthYear: DAY_MONTH_YEAR,
    monthYear: MONTH_YEAR,
    year: DateFormat.Year,
  }[format];
  return convertDateFormatToString(date, DateFormat.StoreDate, to, false);
}

/** Stable sort by date; entries without a valid date go last, in stored order. */
function sortByDate<T extends { date: string }>(items: T[]): T[] {
  const rank = (i: T) => (isFullDate(i.date) ? 0 : 1);
  return [...items].sort((a, b) => rank(a) - rank(b) || (rank(a) === 0 ? a.date.localeCompare(b.date) : 0));
}

/**
 * The items the reader draws: calendar events (labels, with the section's overrides applied) or the
 * hand-written entries (cards), sorted by date. Hidden items are dropped unless `includeHidden`
 * (the editor lists them greyed out). Overrides for events that no longer exist are ignored.
 */
export function timelineItems(config: TimelineConfig, calevents: CalEventModel[] | undefined, includeHidden: boolean): TimelineItem[] {
  let items: TimelineItem[];
  if (config.source === 'entries') {
    items = config.entries.map((e) => ({
      key: e.id,
      date: e.date,
      title: e.title,
      subtitle: e.subtitle,
      text: e.text,
      image: e.image,
      imageAlt: e.imageAlt,
      link: e.link,
      hidden: false,
      kind: 'card' as const,
    }));
  } else {
    const overrides = new Map(config.eventOverrides.map((o) => [o.eventKey, o]));
    items = (calevents ?? [])
      .filter((e) => typeof e?.startDate === 'string' && e.startDate.trim().length > 0)
      .map((e) => {
        const o = overrides.get(e.okey);
        return {
          key: e.okey,
          date: e.startDate.trim(),
          title: e.name?.trim() ?? '',
          subtitle: '',
          text: '',
          image: '',
          imageAlt: '',
          link: o?.link ?? '',
          hidden: o?.hidden ?? false,
          kind: 'label' as const,
        };
      });
  }
  return sortByDate(items).filter((i) => includeHidden || !i.hidden);
}

/** A new, empty hand-written entry; only the date is set. */
export function newTimelineEntry(date: string, id: string): TimelineEntryBlock {
  return { id, date, title: '', subtitle: '', text: '', image: '', imageAlt: '', link: '' };
}

/**
 * Normalises a config before it is saved: every field present, entries sorted by date, overrides
 * kept only for existing events and only when they change something, and the unused source emptied.
 */
export function prepareTimelineForSave(config: TimelineConfig, eventKeys: readonly string[]): TimelineConfig {
  const full = withTimelineDefaults(config);
  const keys = new Set(eventKeys);
  const overrides: TimelineEventOverride[] = full.eventOverrides.filter((o) => keys.has(o.eventKey) && (o.hidden || !!o.link));
  return {
    ...full,
    entries: full.source === 'entries' ? sortByDate(full.entries) : [],
    eventOverrides: full.source === 'calendar' ? overrides : [],
  };
}

/**
 * Maps the calendar events onto timeline entries, oldest first. An event without a date cannot be
 * placed on a chronology and is dropped; the event `url` doubles as the optional image source.
 */
export function toTimelineEntries(calevents: CalEventModel[] | undefined): TimelineEntry[] {
  return (calevents ?? [])
    .filter((e) => typeof e?.startDate === 'string' && e.startDate.trim().length > 0)
    .map((e) => ({
      okey: e.okey,
      title: e.name?.trim() ?? '',
      date: e.startDate.trim(),
      imageUrl: e.url?.trim() ?? '',
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}
