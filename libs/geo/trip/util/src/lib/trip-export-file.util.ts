import { AvatarInfo, TripModel } from '@okr/shared-models';
import { convertDateFormatToString, DateFormat, getFullName, neutralizeCsvFormula, slugLocalPart } from '@okr/shared-util-core';

import { TripExportFormData, TripExportLookup, TripStatsExportRow } from './trip-export.util';
import { formatTripTime } from './trip.util';

/** Translated column headers of the CSV files. */
export interface TripExportHeaders {
  boat: string; boatType: string; person: string; km: string; trips: string; total: string;
  startDate: string; startTime: string; endDate: string; endTime: string;
  crew: string; cox: string; destination: string; state: string; notes: string;
}

const LIST_NAMES = { boats: 'bootsstatistik', members: 'personenstatistik', trips: 'ausfahrten' } as const;

/** The statistics as CSV rows, headers first; the comparison has two columns per year and the total at the end. */
export function statsToCsvRows(
  rows: TripStatsExportRow[], data: TripExportFormData, lookup: TripExportLookup, h: TripExportHeaders
): string[][] {
  const isBoats = data.listType !== 'members';
  const isComparison = data.period === 'comparison';
  const years = isComparison ? (rows[0]?.years ?? []).map((y) => y.year) : [];
  const header = [
    ...(isBoats ? [h.boat, h.boatType] : [h.person]),
    ...years.flatMap((year) => [`${year} ${h.km}`, `${year} ${h.trips}`]),
    ...(isComparison ? [`${h.total} ${h.km}`, `${h.total} ${h.trips}`] : [h.km, h.trips])
  ];
  return [header, ...rows.map((row) => [
    neutralizeCsvFormula(row.name),
    ...(isBoats ? [neutralizeCsvFormula(boatTypeLabel(row.subType, lookup))] : []),
    ...(isComparison ? row.years.flatMap((y) => [String(y.km), String(y.trips)]) : []),
    String(row.km), String(row.trips)
  ])];
}

/** The trips as CSV rows, headers first. */
export function tripsToCsvRows(trips: TripModel[], lookup: TripExportLookup, h: TripExportHeaders): string[][] {
  const header = [
    h.startDate, h.startTime, h.endDate, h.endTime, h.boat, h.boatType, h.crew, h.cox, h.destination, h.km, h.state, h.notes
  ];
  return [header, ...trips.map((trip) => {
    const boat = boatOf(trip, lookup);
    return [
      formatDate(trip.startDate, DateFormat.ViewDate), formatTripTime(trip.startTime),
      formatDate(trip.endDate, DateFormat.ViewDate), formatTripTime(trip.endTime),
      boat?.name ?? '',
      boatTypeLabel(boat?.type ?? '', lookup),
      (trip.participants ?? []).map((p) => personName(p, lookup)).join(', '),
      trip.cox ? personName(trip.cox, lookup) : '',
      destinationOf(trip),
      kmOf(trip) === null ? '' : String(kmOf(trip)),
      trip.state ? lookup.state(trip.state) : '',
      trip.notes ?? ''
    ].map(neutralizeCsvFormula); // the whole row: every member can write trips, also a date that is none
  })];
}

/** The export as JSON: codes instead of labels, and only the fields listed here, never a whole trip document. */
export function toExportJson(
  content: { stats: TripStatsExportRow[] } | { trips: TripModel[] },
  data: TripExportFormData, lookup: TripExportLookup, exportedAt: string
): Record<string, unknown> {
  return {
    exportedAt,
    listType: data.listType,
    year: data.period === 'comparison' ? null : data.year,
    filter: {
      boat: data.boat ? { key: data.boat.key, name: boatName(data.boat) } : null,
      person: data.person ? { key: data.person.key, name: getFullName(data.person.name1, data.person.name2) } : null
    },
    rows: 'stats' in content
      ? content.stats.map((row) => ({
        key: row.key, name: row.name,
        ...(data.listType === 'boats' ? { type: row.subType } : {}),
        km: row.km, trips: row.trips,
        ...(data.period === 'comparison' ? { years: row.years } : {})
      }))
      : content.trips.map((trip) => tripToJson(trip, lookup))
  };
}

/** e.g. `logbuch_bootsstatistik_2026_seventy-five.csv` */
export function tripExportFileName(data: TripExportFormData): string {
  const parts = [
    'logbuch', LIST_NAMES[data.listType],
    data.period === 'comparison' ? 'jahresvergleich' : String(data.year),
    data.boat ? slugLocalPart(boatName(data.boat)) : '',
    data.person ? slugLocalPart(getFullName(data.person.name1, data.person.name2)) : ''
  ];
  return `${parts.filter(Boolean).join('_')}.${data.format}`;
}

function tripToJson(trip: TripModel, lookup: TripExportLookup): Record<string, unknown> {
  const person = (p: AvatarInfo): { key: string; name: string } => ({ key: p.key, name: personName(p, lookup) });
  return {
    key: trip.okey,
    startDate: formatDate(trip.startDate, DateFormat.IsoDate), startTime: formatTripTime(trip.startTime),
    endDate: formatDate(trip.endDate, DateFormat.IsoDate), endTime: formatTripTime(trip.endTime),
    boat: boatOf(trip, lookup),
    crew: (trip.participants ?? []).map(person),
    cox: trip.cox ? person(trip.cox) : null,
    destination: destinationOf(trip),
    km: kmOf(trip),
    state: trip.state ?? '',
    notes: trip.notes ?? ''
  };
}

function boatOf(trip: TripModel, lookup: TripExportLookup): { key: string; name: string; type: string } | null {
  const boat = trip.resource;
  if (!boat) return null;
  const current = boat.key ? lookup.boat(boat.key) : undefined;
  return { key: boat.key, name: current?.name ?? boatName(boat), type: current?.subType ?? boat.subType ?? '' };
}

function boatName(boat: AvatarInfo): string {
  return boat.name2 || boat.name1;
}

function boatTypeLabel(subType: string, lookup: TripExportLookup): string {
  return subType ? lookup.boatType(subType) : '';
}

function personName(person: AvatarInfo, lookup: TripExportLookup): string {
  return (person.key ? lookup.person(person.key) : undefined) || getFullName(person.name1, person.name2);
}

function destinationOf(trip: TripModel): string {
  return [...(trip.locations ?? []).map((l) => l.name2 || l.name1), trip.customLocationLabel].filter(Boolean).join(', ');
}

/** null for a distance that is missing or not a number */
function kmOf(trip: TripModel): number | null {
  const km = Number(trip.distance ?? NaN);
  return Number.isFinite(km) ? km : null;
}

/** '' for a missing date; a mistyped one stays as stored, one bad trip must not stop the export */
function formatDate(date: string | undefined, format: DateFormat): string {
  if (!date) return '';
  return convertDateFormatToString(date, DateFormat.StoreDate, format, false) || date;
}
