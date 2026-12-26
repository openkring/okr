import { AvatarInfo, DiaryAutomation, DiaryModel, LocationModel } from '@okr/shared-models';
import { addDuration, distanceKm } from '@okr/shared-util-core';

import { diaryAlbumKeys } from './diary-album.util';
import { addDiaryAvatar, locationAvatar } from './diary-avatar.util';
import { getDiaryIndex } from './diary-index.util';
import { normaliseLocationLabel } from './location-normalise';

export const DEFAULT_DIARY_TIMEZONE = 'Europe/Zurich';

/** Both parts off; the times are what the owner sees when switching one on. */
export const DEFAULT_DIARY_AUTOMATION: DiaryAutomation = {
  createEntry: false,
  entryTime: '06:00',
  addLocation: false,
  morningTime: '06:00',
  eveningTime: '22:00',
  timezone: DEFAULT_DIARY_TIMEZONE,
};

/** A plain place counts as «here» up to this distance, unless it says otherwise (`DIARY_PLACE_RADIUS`). */
export const DIARY_NEAR_KM = 30;

/** `LocationModel.properties` key: the km within which a place stands for the surrounding area, e.g. a sea leg. */
export const DIARY_PLACE_RADIUS = 'radiusKm';

/** Location types that are never where someone is: rowing targets, and areas whose coordinate is only a centre. */
const NO_PLACE_TYPES = new Set(['logbuch', 'district', 'region', 'country', 'continent']);

/** The settings with every missing field filled in (legacy docs have none). */
export function diaryAutomationOf(source: { automation?: Partial<DiaryAutomation> } | undefined): DiaryAutomation {
  return { ...DEFAULT_DIARY_AUTOMATION, ...(source?.automation ?? {}) };
}

/** Wall clock of `now` in an IANA zone; an unknown zone falls back to Zurich. */
export function diaryLocalTime(now: Date, timezone: string): { date: string; time: string } {
  const options: Intl.DateTimeFormatOptions = {
    hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  };
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat('en-CA', { ...options, timeZone: timezone || DEFAULT_DIARY_TIMEZONE });
  } catch {
    format = new Intl.DateTimeFormat('en-CA', { ...options, timeZone: DEFAULT_DIARY_TIMEZONE });
  }
  const parts: Record<string, string> = {};
  for (const part of format.formatToParts(now)) parts[part.type] = part.value;
  return { date: `${parts['year']}${parts['month']}${parts['day']}`, time: `${parts['hour']}:${parts['minute']}` };
}

/** The day whose entry is due now, or undefined while it is switched off or too early. */
export function dueDiaryEntryDate(automation: DiaryAutomation, now: Date): string | undefined {
  if (!automation.createEntry) return undefined;
  const local = diaryLocalTime(now, automation.timezone);
  return local.time >= automation.entryTime ? local.date : undefined;
}

export interface DiaryPositionSlot {
  /** unique per day and time; the phone remembers the last one it served */
  id: string;
  /** StoreDate of the entry the place belongs to */
  date: string;
}

/**
 * The position slot that is open now: the latest of the two times that has passed. Before the first one it is still
 * yesterday's evening, so opening the app after midnight adds the place to the day that just ended.
 */
export function openDiaryPositionSlot(automation: DiaryAutomation, now: Date): DiaryPositionSlot | undefined {
  if (!automation.addLocation) return undefined;
  const times = [automation.morningTime, automation.eveningTime].filter(Boolean).sort();
  if (times.length === 0) return undefined;
  const { date, time } = diaryLocalTime(now, automation.timezone);
  const passed = times.filter(t => t <= time);
  if (passed.length > 0) return { id: `${date}T${passed[passed.length - 1]}`, date };
  const yesterday = addDuration(date, { days: -1 });
  return { id: `${yesterday}T${times[times.length - 1]}`, date: yesterday };
}

export type DiaryPlace = Pick<LocationModel, 'okey' | 'name' | 'latitude' | 'longitude'>
  & Partial<Pick<LocationModel, 'type' | 'isArchived' | 'properties'>>;

function placeRadius(place: DiaryPlace): number {
  const own = Number((place.properties ?? []).find(p => p.key === DIARY_PLACE_RADIUS)?.value);
  return Number.isFinite(own) && own > 0 ? own : DIARY_NEAR_KM;
}

function isDiaryPlace(place: DiaryPlace): boolean {
  if (place.isArchived || !place.name || NO_PLACE_TYPES.has(place.type ?? '')) return false;
  if (!Number.isFinite(place.latitude) || !Number.isFinite(place.longitude)) return false;
  return place.latitude !== 0 || place.longitude !== 0;   // 0/0 = no coordinate entered
}

/**
 * The place nearest to a position. A plain place comes first; only then the places that stand for a wider area
 * (a sea leg) and reach this far. Nothing in reach = undefined: a wrong place is worse than none.
 */
export function nearestDiaryPlace<T extends DiaryPlace>(position: { latitude: number; longitude: number }, places: T[]): T | undefined {
  const here = { lat: position.latitude, lng: position.longitude };
  const reachable = places
    .filter(isDiaryPlace)
    .map(place => ({ place, km: distanceKm(here, { lat: place.latitude, lng: place.longitude }) }))
    .filter(({ place, km }) => km <= placeRadius(place))
    .sort((a, b) => a.km - b.km);
  // a wide area is only an answer where no plain place is near, even if its centre is closer
  return (reachable.find(r => placeRadius(r.place) <= DIARY_NEAR_KM) ?? reachable[0])?.place;
}

/**
 * The fields to write when `place` joins the entry, or undefined when it is already there, linked or as free text of
 * the same name.
 */
export function addPlaceToDiary(diary: DiaryModel, place: DiaryPlace): Pick<DiaryModel, 'locations' | 'albumKeys' | 'index'> | undefined {
  const before: AvatarInfo[] = diary.locations ?? [];
  const label = normaliseLocationLabel(place.name);
  if (before.some(l => !l.key && normaliseLocationLabel(l.name1 || l.label) === label)) return undefined;
  const locations = addDiaryAvatar(before, locationAvatar(place as LocationModel));
  if (locations === before) return undefined;
  const next = { ...diary, locations };
  return { locations, albumKeys: diaryAlbumKeys(next), index: getDiaryIndex(next) };
}

/** A position read on the phone, waiting to be sent. */
export interface DiaryPositionReading {
  /** StoreDate of the entry it belongs to */
  date: string;
  latitude: number;
  longitude: number;
  /** okey of the nearest shared town, looked up on the phone; the server checks it */
  placeKey?: string;
}

/** Readings sent in one call; the rest waits for the next. */
export const MAX_DIARY_READINGS = 20;
