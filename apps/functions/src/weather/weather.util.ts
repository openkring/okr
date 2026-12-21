// `onSchedule({ timeZone })` only controls WHEN the job fires — the container itself runs in
// UTC, so `toStoreDate`/`toStoreDateTime` (srv/zurich-time.ts) pin the formatting to
// Europe/Zurich explicitly rather than inherit it from the host. Without that, `fetchedAt`
// would mis-stamp (the widgets show "last updated" two hours out) and the interval gate would
// read yesterday's document between 22:00 and midnight UTC.
import { isRegisterLocation } from '@okr/shared-util-functions';

import { toStoreDate, toStoreDateTime } from '../srv/zurich-time';

/**
 * The tag that marks a location as a weather location.
 *
 * Tag VALUES are stored as i18n keys in this repo, not as plain words — the `tags` definition
 * for `location` reads `@tag.important, @tag.review, @tag.selectable, @tag.test, @tag.weather`,
 * and a record carries that key verbatim. Matching on the bare word `weather` finds nothing and
 * fails the way this kind of mistake always does: the run succeeds and logs "no locations".
 */
export const WEATHER_TAG = '@tag.weather';

/** True when a record's comma-separated `tags` field carries the weather tag. */
export function hasWeatherTag(tags: string | undefined): boolean {
  return (tags ?? '').split(',').map((t) => t.trim()).includes(WEATHER_TAG);
}

/**
 * A location the forecast is fetched for: weather-tagged and NOT an address-register location
 * (spec 1.164) — a home's coordinates must never reach the weather provider, whatever its tags.
 */
export function isWeatherLocation(loc: Pick<LocationDoc, 'tags' | 'tenants'>): boolean {
  return hasWeatherTag(loc.tags) && !isRegisterLocation(loc);
}

/** Firestore's limit for the values of one `array-contains-any` filter. */
export const ARRAY_CONTAINS_ANY_LIMIT = 30;

/**
 * The tenant ids to read locations for, in chunks of at most 30 (spec 1.229 §10, final review C2). `system` is left
 * out: its ~14,000 shared places are never read in bulk; the weather-tagged ones are read by their tag
 * (`tags == WEATHER_TAG`, the only tag adoption keeps on a shared place).
 */
export function weatherTenantChunks(tenantIds: string[], size = ARRAY_CONTAINS_ANY_LIMIT): string[][] {
  const ids = [...new Set(tenantIds.filter((t) => !!t && t !== 'system'))].sort();
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

/** The locations of several query results to fetch the forecast for: deduped by okey, not archived, weather-tagged, with coordinates. */
export function weatherLocationsOf(lists: LocationDoc[][]): LocationDoc[] {
  const byKey = new Map<string, LocationDoc>();
  for (const list of lists) for (const l of list) if (!byKey.has(l.okey)) byKey.set(l.okey, l);
  return [...byKey.values()]
    .filter((l) => l.isArchived !== true)
    .filter((l) => isWeatherLocation(l))
    .filter((l) => Number.isFinite(l.latitude) && Number.isFinite(l.longitude));
}

/** Identifies which service produced a document — stored so a provider swap stays traceable. */
export const PROVIDER = 'open-meteo';

/**
 * Pure transformation of a provider response into `weather` documents.
 *
 * Kept apart from `fetch-weather.ts` so it can be tested without importing the scheduler
 * trigger: the field names below are guesses about someone else's API until something
 * actually runs them against a real payload.
 */
export interface LocationDoc {
  okey: string;
  name: string;
  latitude: number;
  longitude: number;
  tags?: string;
  tenants?: string[];
  isArchived?: boolean;
}

export interface OpenMeteoResponse {
  daily: Record<string, (number | string)[]>;
  hourly: Record<string, (number | string)[]>;
  /** Set when the request asked for `timezone: 'auto'`: the zone resolved for the coordinates. */
  timezone?: string;
  utc_offset_seconds?: number;
}

/**
 * The Marine API's answer. Every value is `null` where the grid has no sea (a Swiss lake, a
 * point far inland) — the only way to tell "no data" from "flat calm".
 */
export interface OpenMeteoMarineResponse {
  daily?: Record<string, (number | string | null)[]>;
  hourly?: Record<string, (number | string | null)[]>;
}

/** A finite number, or undefined — for the optional sea-state fields, where 0 would be a lie. */
export function optNum(value: number | string | null | undefined): number | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  const n = typeof value === 'string' ? Number(value) : value;
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Today as a StoreDate at the location: `now` shifted by the provider's UTC offset. Without an
 * offset (a legacy response, or one fetched with a fixed zone) it falls back to Europe/Zurich.
 */
export function localStoreDate(now: Date, utcOffsetSeconds?: number): string {
  if (utcOffsetSeconds === undefined || !Number.isFinite(utcOffsetSeconds)) return toStoreDate(now);
  const shifted = new Date(now.getTime() + utcOffsetSeconds * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${shifted.getUTCFullYear()}${pad(shifted.getUTCMonth() + 1)}${pad(shifted.getUTCDate())}`;
}

/** Copies the defined entries only, so an absent sea state leaves no key behind (Firestore rejects undefined). */
function defined(values: Record<string, number | undefined>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(values)) if (v !== undefined) out[k] = v;
  return out;
}

/** The sea state of one marine series entry, keyed by its local ISO time. */
function marineIndex(series: Record<string, (number | string | null)[]> | undefined): Map<string, number> {
  const byTime = new Map<string, number>();
  ((series?.['time'] ?? []) as string[]).forEach((iso, i) => byTime.set(iso, i));
  return byTime;
}

/** `'2026-08-29T16:00'` (Open-Meteo's local ISO) → `{ date: '20260829', time: '16:00' }`. */
export function splitIsoLocal(iso: string): { date: string; time: string } {
  const [datePart, timePart = '00:00'] = iso.split('T');
  return { date: datePart.replace(/-/g, ''), time: timePart.slice(0, 5) };
}

export function num(value: number | string | undefined): number {
  const n = typeof value === 'string' ? Number(value) : value;
  return Number.isFinite(n) ? (n as number) : 0;
}

/**
 * Hours since a StoreDateTime, or Infinity when the stamp is missing or unparsable — an
 * unreadable stamp must mean "fetch now", never "skip forever" (a NaN comparison would be
 * false against any interval and skip the location on every run, forever).
 *
 * Both sides are read as Europe/Zurich wall clock, so the difference is real elapsed time —
 * except across a DST switch, where it is off by an hour once a year. With a 4-hour interval
 * that is not worth a date library.
 */
export function hoursSince(storeDateTime: string | undefined, now: Date): number {
  if (!storeDateTime || storeDateTime.length < 14) return Number.POSITIVE_INFINITY;
  const asEpoch = (stamp: string): number => Date.UTC(
    Number(stamp.slice(0, 4)), Number(stamp.slice(4, 6)) - 1, Number(stamp.slice(6, 8)),
    Number(stamp.slice(8, 10)), Number(stamp.slice(10, 12)), Number(stamp.slice(12, 14)));
  const then = asEpoch(storeDateTime);
  if (Number.isNaN(then)) return Number.POSITIVE_INFINITY;
  return (asEpoch(toStoreDateTime(now)) - then) / 3_600_000;
}

/** Builds the per-day documents for one location out of a single provider response. */
export function buildWeatherDocs(
  location: LocationDoc, data: OpenMeteoResponse, now: Date, marine?: OpenMeteoMarineResponse
): Record<string, unknown>[] {
  // The location's own today: in Ushuaia it is still yesterday for the first hours of a Zurich day.
  const today = localStoreDate(now, data.utc_offset_seconds);
  const fetchedAt = toStoreDateTime(now);

  // Both requests ask for `timezone: 'auto'` at the same coordinates, so their local ISO times
  // line up; joining on the time string (not the array index) survives a shorter marine series.
  const marineHour = marineIndex(marine?.hourly);
  const marineDay = marineIndex(marine?.daily);
  const mh = (name: string, iso: string) => {
    const i = marineHour.get(iso);
    return i === undefined ? undefined : optNum(marine?.hourly?.[name]?.[i]);
  };
  const md = (name: string, iso: string) => {
    const i = marineDay.get(iso);
    return i === undefined ? undefined : optNum(marine?.daily?.[name]?.[i]);
  };

  // Group the hourly series by day first, so each document carries only its own hours.
  const hoursByDate = new Map<string, Record<string, unknown>[]>();
  const times = (data.hourly?.['time'] ?? []) as string[];
  times.forEach((iso, i) => {
    const { date, time } = splitIsoLocal(iso);
    const precipitation = num(data.hourly['precipitation']?.[i]);
    const wind = num(data.hourly['wind_speed_10m']?.[i]);
    const temp = num(data.hourly['temperature_2m']?.[i]);
    const hour = {
      time,
      code: num(data.hourly['weather_code']?.[i]),
      isDay: num(data.hourly['is_day']?.[i]) === 1,
      temp,
      // Open-Meteo's standard forecast has no ensemble spread; the widgets hide a range
      // that equals its value, so writing the value twice degrades gracefully to "no range"
      // rather than to a fake one.
      tempMin: temp, tempMax: temp,
      precipitation,
      precipitationMin: precipitation, precipitationMax: precipitation,
      precipitationProbability: num(data.hourly['precipitation_probability']?.[i]),
      wind, windMin: wind, windMax: wind,
      windDirection: num(data.hourly['wind_direction_10m']?.[i]),
      gusts: num(data.hourly['wind_gusts_10m']?.[i]),
      sunshineMinutes: Math.round(num(data.hourly['sunshine_duration']?.[i]) / 60),
      ...defined({
        waveHeight: mh('wave_height', iso),
        waveDirection: mh('wave_direction', iso),
        wavePeriod: mh('wave_period', iso),
        swellHeight: mh('swell_wave_height', iso),
        swellPeriod: mh('swell_wave_period', iso),
      }),
    };
    hoursByDate.set(date, [...(hoursByDate.get(date) ?? []), hour]);
  });

  const dates = (data.daily?.['time'] ?? []) as string[];
  return dates.map((iso, i) => {
    const date = iso.replace(/-/g, '');
    const precipitation = num(data.daily['precipitation_sum']?.[i]);
    return {
      okey: `${location.okey}-${date}`,
      tenants: location.tenants ?? [],
      isArchived: false,
      index: `${location.name} ${date}`.toLowerCase(),
      locationKey: location.okey,
      date,
      fetchedAt,
      provider: PROVIDER,
      ...(data.timezone ? { timezone: data.timezone } : {}),
      ...(Number.isFinite(data.utc_offset_seconds) ? { utcOffsetSeconds: data.utc_offset_seconds } : {}),
      // A day still in the future (or today) is a forecast; anything earlier has happened and
      // freezes on the next run. This is the whole archiving mechanism.
      isForecast: date >= today,
      daily: {
        code: num(data.daily['weather_code']?.[i]),
        tempMin: num(data.daily['temperature_2m_min']?.[i]),
        tempMax: num(data.daily['temperature_2m_max']?.[i]),
        precipitation,
        precipitationMin: precipitation, precipitationMax: precipitation,
        precipitationProbability: num(data.daily['precipitation_probability_max']?.[i]),
        windMax: num(data.daily['wind_speed_10m_max']?.[i]),
        gustsMax: num(data.daily['wind_gusts_10m_max']?.[i]),
        sunshineMinutes: Math.round(num(data.daily['sunshine_duration']?.[i]) / 60),
        sunrise: splitIsoLocal(String(data.daily['sunrise']?.[i] ?? '')).time,
        sunset: splitIsoLocal(String(data.daily['sunset']?.[i] ?? '')).time,
        ...defined({
          waveHeightMax: md('wave_height_max', iso),
          waveDirection: md('wave_direction_dominant', iso),
          wavePeriodMax: md('wave_period_max', iso),
          swellHeightMax: md('swell_wave_height_max', iso),
        }),
      },
      hourly: hoursByDate.get(date) ?? [],
      notes: '',
    };
  });
}
