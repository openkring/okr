import { CalEventModel, ColorIonic, TIMELINE_CONFIG_SHAPE, TimelineConfig } from '@okr/shared-models';

/** One point on the timeline: what happened, when, and optionally a picture of it. */
export interface TimelineEntry {
  okey: string;
  title: string;
  date: string;      // startDate in store format
  imageUrl: string;  // '' renders the entry without an image
}

/** Firestore reads return raw documents — older sections lack the newer fields. */
export function withTimelineDefaults(config: TimelineConfig | undefined): TimelineConfig {
  // legacy look (spec §6.2, left column); Task 2 replaces this with the full coalescing version
  return {
    orientation: config?.orientation ?? TIMELINE_CONFIG_SHAPE.orientation,
    source: 'calendar',
    spacing: 'even',
    labelLayout: 'row',
    dateFormat: 'dayMonth',
    dateStyle: { size: 's', color: ColorIonic.Primary },
    titleStyle: { size: 'm', color: ColorIonic.Dark },
    yearTicks: false,
    axisColor: ColorIonic.Medium,
    entries: [],
    eventOverrides: [],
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
