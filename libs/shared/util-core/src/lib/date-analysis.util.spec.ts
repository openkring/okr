import { describe, expect, it } from 'vitest';

import { AddressModel } from '@okr/shared-models';

import { DateAnalysisRow, filterByDateRange, sortDateAnalysis, vaultDatesByPerson } from './date-analysis.util';

const row = (id: string, firstName: string, name: string, date: string): DateAnalysisRow =>
  ({ id, avatarKey: `person.${id}`, firstName, name, date });

describe('filterByDateRange', () => {
  it('includes both limits and counts entries without a complete date', () => {
    const rows = [
      row('1', '', '', '19800101'), row('2', '', '', '19801231'), row('3', '', '', '19810101'),
      row('4', '', '', ''), row('5', '', '', '19800000'), row('6', '', '', '00000415'),
    ];
    const result = filterByDateRange(rows, '19800101', '19801231');
    expect(result.rows.map(r => r.id)).toEqual(['1', '2']);
    expect(result.withoutDate).toBe(3);
  });
});

describe('sortDateAnalysis', () => {
  const rows = [row('1', 'Zoe', 'Bay', '20200101'), row('2', 'Anna', 'Äbi', '20210101'), row('3', 'Carl', 'Bay', '20200101')];
  const ids = (field: 'firstName' | 'name' | 'date', asc: boolean) => sortDateAnalysis(rows, field, asc).map(r => r.id);

  it('sorts by every column in both directions, ties by name', () => {
    expect(ids('firstName', true)).toEqual(['2', '3', '1']);
    expect(ids('firstName', false)).toEqual(['1', '3', '2']);
    expect(ids('name', true)).toEqual(['2', '3', '1']);
    expect(ids('date', true)).toEqual(['3', '1', '2']);
    expect(ids('date', false)).toEqual(['2', '3', '1']);
  });

  it('leaves the input as it is', () => {
    sortDateAnalysis(rows, 'date', false);
    expect(rows.map(r => r.id)).toEqual(['1', '2', '3']);
  });
});

describe('vaultDatesByPerson', () => {
  const address = (over: Partial<AddressModel>): AddressModel => Object.assign(new AddressModel('scs'), over);

  it('keeps complete dates of the channel by person key', () => {
    const dates = vaultDatesByPerson([
      address({ parentKey: 'person.p1', addressChannel: 'dob', dob: '19800229' }),
      address({ parentKey: 'person.p2', addressChannel: 'dob', dob: '19850000' }),
      address({ parentKey: 'person.p3', addressChannel: 'dod', dod: '20200101' }),
      address({ parentKey: 'org.o1', addressChannel: 'dob', dob: '19800101' }),
    ], 'dob');
    expect([...dates]).toEqual([['p1', '19800229']]);
  });
});
