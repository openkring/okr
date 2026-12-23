import { WEATHER_SECTION_SHAPE, WeatherSection, WeatherVariant } from '@okr/shared-models';

/**
 * The weather page (2026-12-21): one segment per place, the CMS page's weather sections inside each.
 * Pure helpers; the page component (`@okr/weather-page`) holds the state.
 */

/** Most places a user can keep: the segment bar scrolls, but every place costs a forecast fetch. */
export const MAX_WEATHER_PLACES = 10;

/** The place keys in first-seen order, empty and repeated keys dropped. */
export function uniqueKeys(keys: readonly (string | undefined)[]): string[] {
  const out: string[] = [];
  for (const key of keys) if (key && !out.includes(key)) out.push(key);
  return out;
}

/**
 * The segments of the page: the user's own places, else the places the page's sections name
 * (bka: all four name Stäfa), so a member who never chose any still sees the club's weather.
 */
export function weatherSegmentKeys(userKeys: readonly string[] | undefined, sectionKeys: readonly (string | undefined)[]): string[] {
  const own = uniqueKeys(userKeys ?? []);
  return own.length ? own : uniqueKeys(sectionKeys);
}

/** The segment to show: the remembered one while it still exists, else the first. '' without segments. */
export function activeWeatherSegment(keys: readonly string[], remembered: string | undefined): string {
  if (remembered && keys.includes(remembered)) return remembered;
  return keys[0] ?? '';
}

/** A place appended to the list; a key already in it is not added twice, and the list stays within the cap. */
export function addWeatherPlace(keys: readonly string[], key: string): string[] {
  if (!key || keys.includes(key) || keys.length >= MAX_WEATHER_PLACES) return [...keys];
  return [...keys, key];
}

/** The keys added since `before`, in order — the places the server still has to tag and fetch. */
export function addedWeatherPlaces(before: readonly string[], after: readonly string[]): string[] {
  return after.filter((k) => !before.includes(k));
}

/**
 * What the page shows while its CMS page has no weather section yet (the seeded page starts empty).
 * `hourly_detail` and `forecast_table` are the two that carry the sea state (waves, swell).
 */
export const DEFAULT_WEATHER_PAGE_VARIANTS: readonly WeatherVariant[] = [
  'hourly_detail', 'day-horizontal', 'forecast_overview', 'forecast_table', 'forecast_detail',
];

/** In-memory weather sections for a page without its own; never stored. */
export function defaultWeatherSections(): WeatherSection[] {
  return DEFAULT_WEATHER_PAGE_VARIANTS.map((variant) => ({
    ...WEATHER_SECTION_SHAPE,
    okey: `weather-page-${variant}`,
    name: variant,
    title: '',
    roleNeeded: 'registered',
    properties: { ...WEATHER_SECTION_SHAPE.properties, variant, locationKey: '' },
  }));
}
