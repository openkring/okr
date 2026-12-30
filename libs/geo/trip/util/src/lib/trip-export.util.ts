import { AvatarInfo, TRACKER_TRIP_TYPE, TripModel, UserModel } from '@okr/shared-models';
import { getFullName, isPrivilegedOr } from '@okr/shared-util-core';

import { aggregateTripStats } from './trip-stats.util';
import { formatTripTime, isTripDeleted } from './trip.util';

/** First year the export knows; an earlier date in a trip is a typing error. */
export const MIN_EXPORT_YEAR = 2000;

export type TripExportListType = 'boats' | 'members' | 'trips';
export type TripExportFormat = 'csv' | 'json' | 'png';

/** The choices of the export modal (spec 1.252 §4). */
export interface TripExportFormData {
  period: 'year' | 'comparison';
  year: number;
  listType: TripExportListType;
  boat: AvatarInfo | undefined;
  person: AvatarInfo | undefined;
  format: TripExportFormat;
}

/** Current records and translated labels; undefined = not known, use the name stored in the trip. */
export interface TripExportLookup {
  boat(key: string): { name: string; subType: string } | undefined;
  person(key: string): string | undefined;
  boatType(subType: string): string;
  state(state: string): string;
}

export interface TripStatsYear { year: number; km: number; trips: number }

export interface TripStatsExportRow {
  key: string;
  name: string;
  subType: string; // boat type code, '' for persons
  km: number;
  trips: number;
  years: TripStatsYear[]; // only in the comparison, without gaps
}

/** Who may export the Logbuch (spec 1.252 §3). A gate in the interface; the rules let every member read the trips. */
export function canExportTrips(user?: UserModel): boolean {
  return isPrivilegedOr('resourceAdmin', user);
}

export function newTripExportFormData(year: number): TripExportFormData {
  return { period: 'year', year, listType: 'boats', boat: undefined, person: undefined, format: 'csv' };
}

/** Replaces a choice the form does not allow: no trips in the comparison, no graph for a single year. */
export function applyExportRules(data: TripExportFormData): TripExportFormData {
  if (data.period === 'comparison') return data.listType === 'trips' ? { ...data, listType: 'boats' } : data;
  return data.format === 'png' ? { ...data, format: 'csv' } : data;
}

/**
 * The trips the choices ask for. Both filters must match; a person matches as rower and as cox.
 * The list of trips also drops deleted trips and other lists, and starts with the oldest.
 */
export function selectTripsForExport(trips: TripModel[], data: TripExportFormData, listId: string): TripModel[] {
  const { boat, person } = data;
  const selected = trips.filter((trip) =>
    trip.type !== TRACKER_TRIP_TYPE &&
    (!boat || trip.resource?.key === boat.key) &&
    (!person || trip.cox?.key === person.key || (trip.participants ?? []).some((p) => p.key === person.key))
  );
  if (data.listType !== 'trips') return selected;
  return selected
    // legacy trips predate the `type` field and belong to the Logbuch
    .filter((trip) => (trip.type || 'logbuch') === listId && !isTripDeleted(trip.state))
    .sort((a, b) => startOf(a).localeCompare(startOf(b)));
}

/** Km and trips per boat or person, most km first; in the comparison also per year. */
export function buildStatsRows(
  trips: TripModel[], data: TripExportFormData, lookup: TripExportLookup, currentYear: number
): TripStatsExportRow[] {
  const entityType = data.listType === 'members' ? 'members' : 'boats';
  const isComparison = data.period === 'comparison';
  const counted = isComparison ? trips.filter((trip) => isExportYear(yearOf(trip), currentYear)) : trips;
  const total = aggregateTripStats(counted, entityType);

  const isShown = (key: string): boolean => entityType === 'boats' || !data.person || key === data.person.key;

  const perYear: { year: number; entries: ReturnType<typeof aggregateTripStats> }[] = [];
  if (isComparison) {
    for (let year = MIN_EXPORT_YEAR; year <= currentYear; year++) {
      const entries = aggregateTripStats(counted.filter((trip) => yearOf(trip) === year), entityType);
      // start with the first year that has figures; a gap after it stays
      if (perYear.length > 0 || Object.keys(entries).some(isShown)) perYear.push({ year, entries });
    }
  }

  const stored = storedNames(counted, entityType);
  return Object.entries(total)
    .filter(([key]) => isShown(key))
    .map(([key, { km, count }]) => ({
      key,
      ...nameOf(key, entityType, lookup, stored.get(key)),
      km: roundKm(km),
      trips: count,
      years: perYear.map(({ year, entries }) => ({ year, km: roundKm(entries[key]?.km ?? 0), trips: entries[key]?.count ?? 0 }))
    }))
    .sort((a, b) => b.km - a.km || a.name.localeCompare(b.name));
}

/** True when the server could not be reached, so that trying again later can help. */
export function isConnectionError(error: unknown, isOnline = true): boolean {
  const code = (error as { code?: unknown } | undefined)?.code;
  return !isOnline || code === 'unavailable' || code === 'deadline-exceeded';
}

/** The total per year over all rows of a comparison. */
export function sumPerYear(rows: TripStatsExportRow[]): TripStatsYear[] {
  return (rows[0]?.years ?? []).map(({ year }, i) => ({
    year,
    km: roundKm(rows.reduce((sum, row) => sum + row.years[i].km, 0)),
    trips: rows.reduce((sum, row) => sum + row.years[i].trips, 0)
  }));
}

function startOf(trip: TripModel): string {
  return `${trip.startDate ?? ''} ${formatTripTime(trip.startTime)}`;
}

/** 0 for a date that is not `yyyyMMdd` */
function yearOf(trip: TripModel): number {
  return /^\d{8}$/.test(trip.startDate ?? '') ? Number(trip.startDate.slice(0, 4)) : 0;
}

function isExportYear(year: number, currentYear: number): boolean {
  return year >= MIN_EXPORT_YEAR && year <= currentYear;
}

function roundKm(km: number): number {
  return Math.round(km * 100) / 100;
}

/** The boat or person as the newest trip stored it, by key. */
function storedNames(trips: TripModel[], entityType: 'boats' | 'members'): Map<string, AvatarInfo> {
  const names = new Map<string, AvatarInfo>();
  for (const trip of [...trips].sort((a, b) => startOf(a).localeCompare(startOf(b)))) {
    const avatars = entityType === 'boats' ? [trip.resource] : [...(trip.participants ?? []), trip.cox];
    for (const avatar of avatars) if (avatar?.key) names.set(avatar.key, avatar);
  }
  return names;
}

function nameOf(
  key: string, entityType: 'boats' | 'members', lookup: TripExportLookup, stored?: AvatarInfo
): { name: string; subType: string } {
  if (entityType === 'boats') {
    return lookup.boat(key) ?? { name: stored?.name2 || stored?.name1 || key, subType: stored?.subType ?? '' };
  }
  return { name: lookup.person(key) || getFullName(stored?.name1, stored?.name2) || key, subType: '' };
}
