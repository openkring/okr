import { describe, expect, it } from 'vitest';

import { AvatarInfo, TripModel, UserModel } from '@okr/shared-models';

import {
  applyExportRules, buildStatsRows, canExportTrips, isConnectionError, newTripExportFormData, selectTripsForExport, sumPerYear,
  TripExportFormData, TripExportLookup
} from './trip-export.util';

const avatar = (key: string, name1: string, name2: string, subType = ''): AvatarInfo =>
  ({ key, name1, name2, subType, type: '', label: '', modelType: 'person' });
const B1 = avatar('B1', '', 'Zander', 'b2x');
const B2 = avatar('B2', '', 'Seventy-Five', 'b8x');
const P1 = avatar('P1', 'Anna', 'Muster');
const P2 = avatar('P2', 'Beat', 'Beispiel');

function trip(patch: Partial<TripModel>): TripModel {
  return {
    okey: 't', state: 'closed', type: 'logbuch', distance: 10, startDate: '20260504', startTime: '08:00',
    participants: [], ...patch
  } as TripModel;
}
const lookup: TripExportLookup = {
  boat: () => undefined, person: () => undefined, boatType: (t) => t, state: (s) => s
};
const base = newTripExportFormData(2026);
const crewTrips = [
  trip({ okey: 't1', resource: B1, participants: [P1, P2], distance: 10 }),
  trip({ okey: 't2', resource: B2, participants: [P1], distance: 5 }),
  trip({ okey: 't3', resource: B1, participants: [P2], cox: P1, distance: 7 })
];

/** the statistic as [key, km, trips] */
function rows(patch: Partial<TripExportFormData>, trips = crewTrips): [string, number, number][] {
  const data = { ...base, ...patch };
  return buildStatsRows(selectTripsForExport(trips, data, 'logbuch'), data, lookup, 2026).map((r) => [r.key, r.km, r.trips]);
}

describe('canExportTrips', () => {
  it.each([['privileged', true], ['resourceAdmin', true], ['admin', true], ['registered', false],
    ['kiosk', false], ['tripAdmin', false], ['treasurer', false]])('%s → %s', (role, expected) => {
    expect(canExportTrips({ roles: { [role]: true } } as unknown as UserModel)).toBe(expected);
  });
  it('is false without a user', () => {
    expect(canExportTrips(undefined)).toBe(false);
  });
});

describe('form rules', () => {
  it('starts with the boat statistics of the year as CSV', () => {
    expect(base).toEqual({ period: 'year', year: 2026, listType: 'boats', boat: undefined, person: undefined, format: 'csv' });
  });
  it('drops the combinations the form disables', () => {
    expect(applyExportRules({ ...base, period: 'comparison', listType: 'trips' }).listType).toBe('boats');
    expect(applyExportRules({ ...base, period: 'year', format: 'png' }).format).toBe('csv');
    expect(applyExportRules({ ...base, period: 'comparison', format: 'png' }).format).toBe('png');
  });
  it('leaves an allowed choice alone', () => {
    const data: TripExportFormData = { ...base, listType: 'trips', boat: B1, format: 'json' };
    expect(applyExportRules(data)).toEqual(data);
  });
});

describe('filters', () => {
  it('boat statistics with a person filter: the boats this person rowed or steered', () => {
    expect(rows({ listType: 'boats', person: P1 })).toEqual([['B1', 17, 2], ['B2', 5, 1]]);
  });
  it('person statistics with a boat filter: everybody in this boat', () => {
    expect(rows({ listType: 'members', boat: B1 })).toEqual([['P1', 17, 2], ['P2', 17, 2]]);
  });
  it('person statistics with a person filter: not the crew mates', () => {
    expect(rows({ listType: 'members', person: P1 })).toEqual([['P1', 22, 3]]);
  });
  it('both filters must match the same trip', () => {
    expect(rows({ listType: 'boats', boat: B2, person: P2 })).toEqual([]);
  });
});

describe('statistics', () => {
  it('leave out deleted, open and tracker trips and boats without a key', () => {
    expect(rows({}, [
      trip({ resource: B1 }),
      trip({ resource: B1, state: 'deleted' }),
      trip({ resource: B1, state: 'open' }),
      trip({ resource: B1, type: 'tracker' }),
      trip({ resource: avatar('', '', 'Gastboot') })
    ])).toEqual([['B1', 10, 1]]);
  });
  it('round the km after summing', () => {
    expect(rows({}, [trip({ resource: B1, distance: 7.1 }), trip({ resource: B1, distance: 7.2 })])).toEqual([['B1', 14.3, 2]]);
  });
  it('use the current name, otherwise the one stored in the newest trip', () => {
    const trips = [
      trip({ resource: avatar('B1', '', 'Neuer Name', 'b2x'), startDate: '20260601' }),
      trip({ resource: avatar('B1', '', 'Alter Name', 'b1x'), startDate: '20260501' }),
      trip({ resource: B2 })
    ];
    const known: TripExportLookup = { ...lookup, boat: (k) => (k === 'B2' ? { name: 'Aktuell', subType: 'b8m' } : undefined) };
    const result = buildStatsRows(trips, base, known, 2026);
    expect(result.map((r) => [r.name, r.subType])).toEqual([['Neuer Name', 'b2x'], ['Aktuell', 'b8m']]);
  });
  it('name a former member from the trip', () => {
    const data: TripExportFormData = { ...base, listType: 'members' };
    expect(buildStatsRows([trip({ cox: P1 })], data, lookup, 2026)[0]).toMatchObject({ key: 'P1', name: 'Anna Muster', subType: '' });
  });
});

describe('comparison', () => {
  const data: TripExportFormData = { ...base, period: 'comparison' };
  it('fills the years without trips', () => {
    const [row] = buildStatsRows([trip({ resource: B1, startDate: '20230504' }), trip({ resource: B1, distance: 4 })], data, lookup, 2026);
    expect(row).toMatchObject({ km: 14, trips: 2 });
    expect(row.years).toEqual([
      { year: 2023, km: 10, trips: 1 }, { year: 2024, km: 0, trips: 0 }, { year: 2025, km: 0, trips: 0 }, { year: 2026, km: 4, trips: 1 }
    ]);
  });
  it('gives every row the same years', () => {
    const result = buildStatsRows([trip({ resource: B1, startDate: '20250504' }), trip({ resource: B2 })], data, lookup, 2026);
    expect(result.map((r) => r.years.map((y) => y.year))).toEqual([[2025, 2026], [2025, 2026]]);
  });
  it('starts at the first counted trip, not at a deleted one', () => {
    const [row] = buildStatsRows([trip({ resource: B1, startDate: '20200504', state: 'deleted' }), trip({ resource: B1 })], data, lookup, 2026);
    expect(row.years.map((y) => y.year)).toEqual([2026]);
  });
  it('starts at the first year that has figures, not at a trip that gives none', () => {
    const guestBoat = trip({ resource: avatar('', '', 'Gastboot'), startDate: '20200504' });
    const [row] = buildStatsRows([guestBoat, trip({ resource: B1 })], data, lookup, 2026);
    expect(row.years.map((y) => y.year)).toEqual([2026]);
  });
  it('copes with a very large number of trips', () => {
    const many = new Array<TripModel>(200_000).fill(trip({ resource: B1, distance: 1 }));
    expect(buildStatsRows(many, data, lookup, 2026)[0]).toMatchObject({ trips: 200_000, years: [{ year: 2026, trips: 200_000 }] });
  });
  it('ignores mistyped dates', () => {
    const bad = ['10260504', '20620504', '', '0202605'].map((startDate) => trip({ resource: B1, startDate }));
    const [row] = buildStatsRows([...bad, trip({ resource: B1 })], data, lookup, 2026);
    expect(row).toMatchObject({ km: 10, trips: 1, years: [{ year: 2026, km: 10, trips: 1 }] });
  });
  it('has no years for a single year', () => {
    expect(buildStatsRows(crewTrips, base, lookup, 2026)[0].years).toEqual([]);
  });
  it('sumPerYear adds the rows', () => {
    const result = buildStatsRows([
      trip({ resource: B1, startDate: '20250504', distance: 10 }), trip({ resource: B2, startDate: '20250504', distance: 20 })
    ], data, lookup, 2025);
    expect(sumPerYear(result)).toEqual([{ year: 2025, km: 30, trips: 2 }]);
  });
});

describe('isConnectionError', () => {
  it('knows a server that cannot be reached', () => {
    expect(isConnectionError({ code: 'unavailable' })).toBe(true);
    expect(isConnectionError({ code: 'deadline-exceeded' })).toBe(true);
  });
  it('blames the connection for any error while the device is offline', () => {
    expect(isConnectionError(new Error('x'), false)).toBe(true);
  });
  it('is false for every other error', () => {
    expect(isConnectionError({ code: 'permission-denied' })).toBe(false);
    expect(isConnectionError(new Error('no canvas'))).toBe(false);
    expect(isConnectionError(undefined)).toBe(false);
  });
});

describe('list of trips', () => {
  const data: TripExportFormData = { ...base, listType: 'trips' };
  const keys = (trips: TripModel[]): string[] => selectTripsForExport(trips, data, 'logbuch').map((t) => t.okey);
  it('keeps open trips, typed boats and legacy trips without a type; drops the rest', () => {
    expect(keys([
      trip({ okey: 'open', state: 'open' }), trip({ okey: 'typed', resource: avatar('', '', 'Gastboot') }),
      trip({ okey: 'legacy', type: undefined }), trip({ okey: 'deleted', state: 'deleted' }),
      trip({ okey: 'permanent', state: 'deleted.permanent' }),
      trip({ okey: 'tracker', type: 'tracker' }), trip({ okey: 'travel', type: 'travel' })
    ])).toEqual(['open', 'typed', 'legacy']);
  });
  it('starts with the oldest and compares both ways a time is stored', () => {
    expect(keys([
      trip({ okey: 'c', startDate: '20260505' }), trip({ okey: 'b', startTime: '0815' }), trip({ okey: 'a', startTime: '08:00' })
    ])).toEqual(['a', 'b', 'c']);
  });
  it('does not change the list it gets', () => {
    const trips = [trip({ okey: 'b', startDate: '20260505' }), trip({ okey: 'a' })];
    keys(trips);
    expect(trips.map((t) => t.okey)).toEqual(['b', 'a']);
  });
});

it.each(['boats', 'members', 'trips'] as const)('a legacy trip without crew and boat does not break %s', (listType) => {
  const legacy = { okey: 'l', state: 'closed', startDate: '20200101', distance: 3 } as TripModel;
  const data: TripExportFormData = { ...base, listType, boat: B1, person: P1 };
  expect(selectTripsForExport([legacy], data, 'logbuch')).toEqual([]);
  expect(() => buildStatsRows([legacy], data, lookup, 2026)).not.toThrow();
});
