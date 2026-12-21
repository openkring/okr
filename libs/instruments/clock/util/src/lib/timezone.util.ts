/**
 * Time-zone arithmetic for the Weltuhr, entirely on `Intl` (no library): a location carries its IANA
 * zone (`LocationModel.timezone`), the conversion and the offsets are the browser's.
 */

/** The device's own zone, e.g. `Europe/Zurich`; `UTC` when the runtime does not say. */
export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** True for a zone `Intl` accepts. */
export function isValidTimeZone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== 'string' || !timeZone) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone });
    return true;
  } catch {
    return false;
  }
}

interface WallClock { year: number; month: number; day: number; hour: number; minute: number; second: number }

function wallClock(timeZone: string, date: Date): WallClock {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour') % 24, minute: get('minute'), second: get('second') };
}

/** The zone's offset to UTC in minutes at `date` (DST included), e.g. 60 for Zurich in winter. */
export function zoneOffsetMinutes(timeZone: string, date: Date): number {
  const w = wallClock(timeZone, date);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  const exact = Math.floor(date.getTime() / 1000) * 1000;
  return Math.round((asUtc - exact) / 60_000);
}

/** Offset of `timeZone` relative to `baseZone` in minutes, e.g. +300 from Zurich to Bangkok in winter. */
export function relativeOffsetMinutes(timeZone: string, baseZone: string, date: Date): number {
  return zoneOffsetMinutes(timeZone, date) - zoneOffsetMinutes(baseZone, date);
}

/** Whether the calendar day in `timeZone` is yesterday (−1), today (0) or tomorrow (+1) seen from `baseZone`. */
export function relativeDay(timeZone: string, baseZone: string, date: Date): -1 | 0 | 1 {
  const a = wallClock(timeZone, date);
  const b = wallClock(baseZone, date);
  const diff = Math.round((Date.UTC(a.year, a.month - 1, a.day) - Date.UTC(b.year, b.month - 1, b.day)) / 86_400_000);
  return diff < 0 ? -1 : diff > 0 ? 1 : 0;
}

/** `HH:mm` in the zone, 24-hour. */
export function formatZoneTime(timeZone: string, date: Date, locale = 'de-CH'): string {
  return new Intl.DateTimeFormat(locale, { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
}

/** Hour and minute in the zone, for the analogue hands. */
export function zoneHourMinute(timeZone: string, date: Date): { hour: number; minute: number } {
  const w = wallClock(timeZone, date);
  return { hour: w.hour, minute: w.minute };
}

/** One 15° band of the time-zone map: nominal offset `hours`, from `west` to `east` longitude. */
export interface UtcBand {
  hours: number;
  west: number;
  east: number;
}

/** The 25 nominal bands UTC−12…UTC+12, each 15° wide around a multiple of 15°; the two at the date line are half bands. */
export function utcBands(): UtcBand[] {
  const bands: UtcBand[] = [];
  for (let h = -12; h <= 12; h++) {
    bands.push({ hours: h, west: Math.max(-180, h * 15 - 7.5), east: Math.min(180, h * 15 + 7.5) });
  }
  return bands;
}

/** The nominal band of a longitude (what the sun says), −12…+12. */
export function bandOfLongitude(longitude: number): number {
  const lng = ((((longitude + 180) % 360) + 360) % 360) - 180;
  return Math.max(-12, Math.min(12, Math.round(lng / 15)));
}

/** The band a zone's actual offset falls into (half-hour zones round towards UTC+∞), clamped to −12…+12. */
export function bandOfOffset(offsetMinutes: number): number {
  return Math.max(-12, Math.min(12, Math.round(offsetMinutes / 60)));
}

/**
 * Longitude of the sun's zenith at `date` (equation of time ignored, ±4°): the day/night terminator of the map
 * is 90° to either side of it.
 */
export function subsolarLongitude(date: Date): number {
  const utcHours = date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600;
  const lng = (12 - utcHours) * 15;
  return ((((lng + 180) % 360) + 360) % 360) - 180;
}

/** True when it is daytime (by the sun, ±6 h of local solar noon) in the band. */
export function isDayBand(band: UtcBand, date: Date): boolean {
  const centre = (band.west + band.east) / 2;
  let d = Math.abs(centre - subsolarLongitude(date)) % 360;
  if (d > 180) d = 360 - d;
  return d <= 90;
}
