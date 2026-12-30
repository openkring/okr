import { describe, expect, it } from 'vitest';

import { AvatarInfo, TripModel } from '@okr/shared-models';

import { newTripExportFormData, TripExportFormData, TripExportLookup, TripStatsExportRow } from './trip-export.util';
import { statsToCsvRows, toExportJson, tripExportFileName, TripExportHeaders, tripsToCsvRows } from './trip-export-file.util';

const avatar = (name2: string, name1 = '', key = 'k', subType = ''): AvatarInfo =>
  ({ key, name1, name2, subType, type: '', label: '', modelType: 'person' });
const base = newTripExportFormData(2026);
const comparison: TripExportFormData = { ...base, period: 'comparison' };
const lookup: TripExportLookup = {
  boat: () => undefined, person: () => undefined,
  boatType: (t) => (t === 'b2x' ? 'Zweier' : t), state: (s) => (s === 'closed' ? 'Abgeschlossen' : s)
};
const h: TripExportHeaders = {
  boat: 'Boot', boatType: 'Bootstyp', person: 'Person', km: 'km', trips: 'Ausfahrten', total: 'Total',
  startDate: 'Startdatum', startTime: 'Startzeit', endDate: 'Enddatum', endTime: 'Endzeit',
  crew: 'Mannschaft', cox: 'Steuerperson', destination: 'Ziel', state: 'Status', notes: 'Bemerkungen'
};
const row: TripStatsExportRow = {
  key: 'B1', name: 'Zander', subType: 'b2x', km: 14.3, trips: 3,
  years: [{ year: 2025, km: 10, trips: 2 }, { year: 2026, km: 4.3, trips: 1 }]
};
const trip = {
  okey: 't1', type: 'logbuch', state: 'closed', distance: 12.5, notes: '=SUM(A1)',
  startDate: '20260504', startTime: '0815', endDate: '20260504', endTime: '10:00',
  resource: avatar('Zander', '', 'B1', 'b2x'),
  participants: [avatar('Muster', 'Anna', 'P1'), avatar('Beispiel', 'Beat', 'P2')],
  locations: [avatar('Rapperswil', '', 'L1')], customLocationLabel: ''
} as unknown as TripModel;
const legacy = { okey: 'l', startDate: '20260504', state: 'open' } as TripModel;

describe('tripExportFileName', () => {
  it('names list type, year and boat', () => {
    expect(tripExportFileName({ ...base, boat: avatar('Seventy-Five') })).toBe('logbuch_bootsstatistik_2026_seventy-five.csv');
  });
  it('writes umlauts out and names the comparison', () => {
    expect(tripExportFileName({ ...comparison, listType: 'members', person: avatar('Müller', 'Zoë'), format: 'png' }))
      .toBe('logbuch_personenstatistik_jahresvergleich_zoe-mueller.png');
  });
  it('puts the boat before the person', () => {
    expect(tripExportFileName({ ...base, listType: 'trips', boat: avatar('Zander'), person: avatar('Muster', 'Anna'), format: 'json' }))
      .toBe('logbuch_ausfahrten_2026_zander_anna-muster.json');
  });
});

describe('statsToCsvRows', () => {
  it('writes one row per boat', () => {
    expect(statsToCsvRows([row], base, lookup, h)).toEqual([['Boot', 'Bootstyp', 'km', 'Ausfahrten'], ['Zander', 'Zweier', '14.3', '3']]);
  });
  it('has no boat type for persons', () => {
    expect(statsToCsvRows([{ ...row, name: 'Anna' }], { ...base, listType: 'members' }, lookup, h))
      .toEqual([['Person', 'km', 'Ausfahrten'], ['Anna', '14.3', '3']]);
  });
  it('adds two columns per year and the total in the comparison', () => {
    expect(statsToCsvRows([row], comparison, lookup, h)).toEqual([
      ['Boot', 'Bootstyp', '2025 km', '2025 Ausfahrten', '2026 km', '2026 Ausfahrten', 'Total km', 'Total Ausfahrten'],
      ['Zander', 'Zweier', '10', '2', '4.3', '1', '14.3', '3']
    ]);
  });
  it('guards a name Excel would run', () => {
    expect(statsToCsvRows([{ ...row, name: '=1+1' }], base, lookup, h)[1][0]).toBe("'=1+1");
  });
});

describe('tripsToCsvRows', () => {
  it('writes the twelve columns', () => {
    expect(tripsToCsvRows([trip], lookup, h)).toEqual([
      ['Startdatum', 'Startzeit', 'Enddatum', 'Endzeit', 'Boot', 'Bootstyp', 'Mannschaft', 'Steuerperson', 'Ziel', 'km', 'Status', 'Bemerkungen'],
      ['04.05.2026', '08:15', '04.05.2026', '10:00', 'Zander', 'Zweier', 'Anna Muster, Beat Beispiel', '', 'Rapperswil', '12.5', 'Abgeschlossen', "'=SUM(A1)"]
    ]);
  });
  it('uses the current names, a typed person keeps theirs', () => {
    const known: TripExportLookup = { ...lookup, boat: () => ({ name: 'Hecht', subType: 'b1x' }), person: (k) => (k === 'P1' ? 'Anna Neu' : undefined) };
    const cells = tripsToCsvRows([{ ...trip, participants: [avatar('Muster', 'Anna', 'P1'), avatar('Gast', '', '')] }], known, h)[1];
    expect([cells[4], cells[5], cells[6]]).toEqual(['Hecht', 'b1x', 'Anna Neu, Gast']);
  });
  it('joins the locations and the typed destination', () => {
    const cells = tripsToCsvRows([{ ...trip, customLocationLabel: 'Ufenau' }], lookup, h)[1];
    expect(cells[8]).toBe('Rapperswil, Ufenau');
  });
  it('keeps a mistyped date as it is stored', () => {
    const cells = tripsToCsvRows([{ ...trip, startDate: '20260231', endDate: '2026' }], lookup, h)[1];
    expect([cells[0], cells[2]]).toEqual(['20260231', '2026']);
  });
  it('guards every text cell, also a date, time or distance that is not one', () => {
    const crafted = {
      ...trip, startDate: '=A1', startTime: '=A2', endDate: '+A3', endTime: '@A4', distance: '=A5' as unknown as number
    };
    const cells = tripsToCsvRows([crafted], lookup, h)[1];
    expect([cells[0], cells[1], cells[2], cells[3], cells[9]]).toEqual(["'=A1", "'=A2", "'+A3", "'@A4", '']);
  });
  it('leaves the missing fields of a legacy trip empty', () => {
    expect(tripsToCsvRows([legacy], lookup, h)[1]).toEqual(['04.05.2026', '', '', '', '', '', '', '', '', '', 'open', '']);
  });
});

describe('toExportJson', () => {
  const at = '2026-12-30T10:00:00.000Z';
  it('describes a comparison', () => {
    expect(toExportJson({ stats: [row] }, comparison, lookup, at)).toEqual({
      exportedAt: at, listType: 'boats', year: null, filter: { boat: null, person: null },
      rows: [{ key: 'B1', name: 'Zander', type: 'b2x', km: 14.3, trips: 3, years: row.years }]
    });
  });
  it('has no type and no years for the persons of one year', () => {
    const json = toExportJson({ stats: [{ ...row, years: [] }] }, { ...base, listType: 'members', person: avatar('Muster', 'Anna', 'P1') }, lookup, at);
    expect(json).toMatchObject({ year: 2026, filter: { boat: null, person: { key: 'P1', name: 'Anna Muster' } } });
    expect(json['rows']).toEqual([{ key: 'B1', name: 'Zander', km: 14.3, trips: 3 }]);
  });
  it('writes only the fields of the table for a trip', () => {
    const secret = { ...trip, tenants: ['scs'], trackRequest: { personKey: 'P1' } };
    const [first] = toExportJson({ trips: [secret] }, { ...base, listType: 'trips' }, lookup, at)['rows'] as Record<string, unknown>[];
    expect(first).toEqual({
      key: 't1', startDate: '2026-05-04', startTime: '08:15', endDate: '2026-05-04', endTime: '10:00',
      boat: { key: 'B1', name: 'Zander', type: 'b2x' },
      crew: [{ key: 'P1', name: 'Anna Muster' }, { key: 'P2', name: 'Beat Beispiel' }], cox: null,
      destination: 'Rapperswil', km: 12.5, state: 'closed', notes: '=SUM(A1)'
    });
  });
  it('keeps a legacy trip', () => {
    const [first] = toExportJson({ trips: [legacy] }, { ...base, listType: 'trips' }, lookup, at)['rows'] as Record<string, unknown>[];
    expect(first).toMatchObject({ endDate: '', endTime: '', boat: null, crew: [], cox: null, destination: '', km: null, notes: '' });
  });
});
