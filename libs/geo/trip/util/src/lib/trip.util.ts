
import { AvatarInfo, CREW_TRACK_DAYS, TripModel } from '@okr/shared-models';
import { addIndexElement, convertDateFormatToString, DateFormat, getCurrentTime, getTodayStr, parseDate } from '@okr/shared-util-core';

/** Editing of an ended trip is allowed for this long after its endTime. */
export const TRIP_EDIT_WINDOW_MS = 15 * 60 * 1000;
/** Default distance (km) of a new trip. */
export const DEFAULT_TRIP_DISTANCE_KM = 1;
/** Highest distance (km) accepted for a trip. */
export const MAX_TRIP_DISTANCE_KM = 500;

/**
 * How many people fit into a boat, derived from its `rboat_type` subType ('b1x' -> 1, 'b4mx' -> 4).
 * A '…p' type is coxed, so its crew is one larger than the rower count ('b8p' -> 9).
 * Returns 0 for an unknown subType — callers treat that as "no limit known".
 */
export function getBoatSeats(subType?: string): number {
  const match = /^b(\d+)(x|m|mx|p)$/.exec(subType ?? '');
  if (!match) return 0;
  return Number(match[1]) + (match[2] === 'p' ? 1 : 0);
}

/**
 * The coxless sweep types that a crew may also row WITH a cox, decided per trip: the club has no
 * own 8+, so the rare coxed outing takes the 8- and the crew says so when picking the boat.
 */
export const COX_OPTIONAL_BOAT_TYPES = ['b8m'];

/** Whether picking a boat of this type asks «mit Cox / ohne Cox». */
export function isCoxOptional(subType?: string): boolean {
  return COX_OPTIONAL_BOAT_TYPES.includes(subType ?? '');
}

/** The coxed variant of a cox-optional type ('b8m' -> 'b8p'); any other type passes through. */
export function toCoxedType(subType: string): string {
  return isCoxOptional(subType) ? subType.replace(/m$/, 'p') : subType;
}

export function newTrip(tenantId: string, type = ''): TripModel {
  const trip = new TripModel(tenantId);
  trip.type = type;
  trip.startDate = getTodayStr(DateFormat.StoreDate);

  trip.startTime = getCurrentTime();
  trip.state = 'draft';
  trip.distance = DEFAULT_TRIP_DISTANCE_KM;
  return trip;
}

/**
 * A fresh trip that repeats an earlier one: same boat, crew and route, but starting now.
 *
 * Everything that identifies the earlier trip (okey, name, index, state, end time, notes, the
 * soft-delete fields) is deliberately NOT carried over — the copy is a brand-new draft that the
 * user still confirms in the edit form. The boat is copied as-is; the caller is responsible for
 * dropping it when it is meanwhile out on another trip or reserved (see TripStore.copyTrip).
 */
export function copyTrip(trip: TripModel, tenantId: string): TripModel {
  const copy = newTrip(tenantId, trip.type);
  copy.resource = trip.resource ? { ...trip.resource } : undefined;
  copy.participants = uniqueParticipants(trip.participants ?? []).map((p) => ({ ...p }));
  // the cox goes with the boat: TripStore.copyTrip drops both when the boat is not free
  if (trip.cox) copy.cox = { ...trip.cox };
  copy.locations = (trip.locations ?? []).map((l) => ({ ...l }));
  copy.customLocationLabel = trip.customLocationLabel;
  copy.distance = trip.distance;
  return copy;
}

/** Whether `now` still lies within `windowMs` after the trip's endTime (true while it is not ended). */
function isWithinEndWindow(trip: TripModel, windowMs: number, now: number): boolean {
  if (!trip.endDate || !trip.endTime) return true;
  // endTime may be 'HH:mm' (DateFormat.Time, what getCurrentTime emits) or legacy 'HHmm';
  // strip non-digits so both yield the 'HHmm' StoreDateTime expects.
  const endHHmm = trip.endTime.replace(/\D/g, '').padStart(4, '0');
  const endDate = parseDate(`${trip.endDate}${endHHmm}00`, DateFormat.StoreDateTime, false);
  if (!endDate) return true;
  return now - endDate.getTime() <= windowMs;
}

/**
 * The single time gate of the Logbuch: a trip stays actionable while it is not yet ended, and for
 * TRIP_EDIT_WINDOW_MS (15 min) after its endTime. Afterwards the kiosk only gets the read-only
 * view — there is no per-action window any more, edit and delete share this one. Admins and tripAdmins are exempt.
 *
 * Called once, before the ActionSheet is built (see the `trips` skill, Rule 0).
 */
export function isTripEditable(trip: TripModel, isAdmin = false, now: number = Date.now()): boolean {
  return isAdmin || isWithinEndWindow(trip, TRIP_EDIT_WINDOW_MS, now);
}

/**
 * The trip as a human reads it: 'dd.MM.yyyy HH:mm'. `newTripName` builds a SORTABLE key
 * ('2026081907:24Gig'), which is what lands in trip.name — unreadable the moment it shows up in
 * a task title or a notification, so anything user-facing formats the trip through here.
 */
export function getTripLabel(trip?: TripModel): string {
  if (!trip) return '';
  const date = convertDateFormatToString(trip.startDate, DateFormat.StoreDate, DateFormat.ViewDate, false);
  // startTime is stored as 'HHmm' by the form and as 'HH:mm' by getCurrentTime — formatTripTime
  // normalises the first and passes the second through unchanged.
  const time = formatTripTime(trip.startTime);
  return [date, time].filter(part => part.length > 0).join(' ');
}

export function newTripName(trip: TripModel): string {
  return `${trip.startDate}${trip.startTime}${trip.resource?.name1 ?? ''}`;
}

export function getTripIndex(trip: TripModel): string {
  let index = '';
  index = addIndexElement(index, 'r', trip.resource?.name2 ?? '');
  index = addIndexElement(index, 'd', trip.startDate);
  // the cox is searchable like any crew member (an 8x with a cox seat keeps it apart from participants)
  const participants = [...(trip.participants ?? []), ...(trip.cox ? [trip.cox] : [])]
    // a keyless participant is a guest: index the keyword in both languages so 'guest'
    // and 'Gast' find the trip, plus the name if one was entered
    .map((p) => [p.key ? '' : 'guest Gast', `${p.name1} ${p.name2}`.trim()].filter(Boolean).join(' '))
    .filter((name) => name.length > 0)
    .join(',');
  index = addIndexElement(index, 'p', participants);
  return index;
}

export function groupTripsByDay(trips: TripModel[]): { date: string; trips: TripModel[] }[] {
  const map = new Map<string, TripModel[]>();
  for (const trip of trips) {
    const key = trip.startDate;
    const bucket = map.get(key) ?? [];
    map.set(key, [...bucket, trip]);
  }
  return Array.from(map.entries())
    .sort(([a], [b]) => b.localeCompare(a))
    // trips within a day sort like the days themselves: newest first.
    // startTime is 'HH:mm' or legacy 'HHmm' — strip non-digits so both compare correctly.
    .map(([date, trips]) => ({
      date,
      trips: [...trips].sort((a, b) => startTimeKey(b).localeCompare(startTimeKey(a))),
    }));
}

function startTimeKey(trip: TripModel): string {
  return (trip.startTime ?? '').replace(/\D/g, '').padStart(4, '0');
}

/** The states of a trip that is still on the water, for queries. Keep in sync with isTripOpen. */
export const OPEN_TRIP_STATES = ['open', 'open.rev'];

/** A trip is open (boat is out on the water) while its state is 'open' or a variant of it ('open.rev'). */
export function isTripOpen(trip: TripModel): boolean {
  return (trip.state ?? '').startsWith('open');
}

/**
 * The still-open trip that already uses this boat, if any — a boat can only be taken out again
 * once the previous trip is closed. `excludeTripKey` skips the trip being edited itself.
 */
export function findOpenTripForBoat(trips: TripModel[], resourceKey: string, excludeTripKey = ''): TripModel | undefined {
  if (!resourceKey) return undefined;
  return trips.find(trip => isTripOpen(trip) && trip.resource?.key === resourceKey && trip.okey !== excludeTripKey);
}

/**
 * A trip that is gone from the lists: soft-deleted ('deleted') or purged by «Logbuch aufräumen»
 * ('deleted.permanent'). 'deleted.corr' is a correction and stays: it counts in the statistics.
 */
export function isTripDeleted(state?: string): boolean {
  return state === 'deleted' || state === 'deleted.permanent';
}

export function matchesStateFilter(state: string, filter: string): boolean {
  if (filter === 'all') return true;
  if (filter === 'revised') return state.endsWith('.rev');
  if (filter === 'corrected') return state.endsWith('.corr');
  // the trip_state category item is named 'cancelled' (its label is "Gelöscht"); the model's
  // actual state value stays 'deleted' — see the deleting-models skill for the naming split.
  if (filter === 'cancelled') return state === 'deleted';
  return state === filter;
}

export function compareTripDate(a: TripModel, b: TripModel): number {
  const keyA = a.startDate + a.startTime;
  const keyB = b.startDate + b.startTime;
  return keyA > keyB ? -1 : keyA < keyB ? 1 : 0;
}

export function formatTripTime(time: string): string {
  if (!time || time.length !== 4) return time ?? '';
  return `${time.substring(0, 2)}:${time.substring(2, 4)}`;
}

/** Last day (StoreDate) on which the crew may still see the track: `endDate` + CREW_TRACK_DAYS; '' for an open trip. */
export function crewTrackDeadline(trip: Pick<TripModel, 'endDate'>): string {
  if (!trip.endDate) return '';
  const end = Date.UTC(Number(trip.endDate.slice(0, 4)), Number(trip.endDate.slice(4, 6)) - 1, Number(trip.endDate.slice(6, 8)));
  return new Date(end + CREW_TRACK_DAYS * 86_400_000).toISOString().slice(0, 10).replace(/-/g, '');
}

/**
 * The trip without its crew-track link fields, for every update of an existing Logbuch trip (spec 1.123).
 * `trackKey` and `trackRequest` belong to the tracker's link transaction (TrackService.linkLogbuch) and the
 * nightly cleanup; only the add path writes `trackRequest`. A modal opened before the phone linked holds a
 * stale copy - writing it back (updateModel merges every field) would redirect the stop push to the wrong
 * person. Left out of the patch, the fields stay as they are in Firestore. Pure; the input is not changed.
 */
export function withoutTrackLink<T extends Pick<TripModel, 'trackKey' | 'trackRequest'>>(trip: T): Omit<T, 'trackKey' | 'trackRequest'> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { trackKey, trackRequest, ...rest } = trip;
  return rest;
}

/**
 * Whether two crew avatars are the same person. A member is identified by its person key; a guest
 * has no key ('') and is told apart by name, so two different guests may sit in the same boat.
 */
export function isSameParticipant(a: AvatarInfo, b: AvatarInfo): boolean {
  if (a.key || b.key) return a.key === b.key;
  return `${a.name1} ${a.name2}`.trim().toLowerCase() === `${b.name1} ${b.name2}`.trim().toLowerCase();
}

/** Whether `person` already sits in `participants`. Pure. */
export function hasParticipant(participants: AvatarInfo[], person: AvatarInfo): boolean {
  return participants.some((p) => isSameParticipant(p, person));
}

/** The crew with every person listed at most once (first occurrence wins). Pure; the input is not changed. */
export function uniqueParticipants(participants: AvatarInfo[]): AvatarInfo[] {
  return participants.filter((p, i) => participants.findIndex((q) => isSameParticipant(p, q)) === i);
}

/** The `TRIP_I18N_KEYS` key of the trip list's title for a trip type (the list's listId). */
export type TripListTitleKey = 'list_title' | 'list_title_travel' | 'list_title_private' | 'list_title_tracker';

/**
 * The title of the trip list for a trip type: «Reisen» for `travel`, «Private Ausfahrten» for `private`, and so on.
 * `logbuch`, `all` and any type without its own title fall back to «Logbuch».
 */
export function tripListTitleKey(type: string | undefined): TripListTitleKey {
  switch (type) {
    case 'travel':  return 'list_title_travel';
    case 'private': return 'list_title_private';
    case 'tracker': return 'list_title_tracker';
    default:        return 'list_title';
  }
}
