import { describe, expect, it } from 'vitest';

import { AbsenceModel, AvatarInfo } from '@okr/shared-models';

import {
  absenceForTask, absenceOn, absencesBetween, fill, fillAbsenceText, filterAbsences, getAbsenceIndex, isAbsenceEnabledIn, newAbsence,
} from './absence.util';

function avatar(key: string, name1: string, name2: string): AvatarInfo {
  return { key, name1, name2, modelType: 'person', type: '', subType: '', label: '' };
}

function absence(personKey: string, fromDate: string, toDate: string, name1 = 'Anna', name2 = 'Muster'): AbsenceModel {
  return { ...new AbsenceModel('scs'), personKey, person: avatar(personKey, name1, name2), fromDate, toDate };
}

describe('isAbsenceEnabledIn', () => {
  it('is on when the list is missing or contains the block', () => {
    expect(isAbsenceEnabledIn(undefined)).toBe(true);
    expect(isAbsenceEnabledIn(['absence'])).toBe(true);
    expect(isAbsenceEnabledIn([])).toBe(false);
  });
});

describe('absenceOn', () => {
  it('counts the first and the last day', () => {
    const list = [absence('p1', '20270102', '20270114')];
    expect(absenceOn(list, 'p1', '20270102')).toBe(list[0]);
    expect(absenceOn(list, 'p1', '20270114')).toBe(list[0]);
    expect(absenceOn(list, 'p1', '20270101')).toBeUndefined();
    expect(absenceOn(list, 'p1', '20270115')).toBeUndefined();
  });

  it('shows the overlapping absence with the latest end', () => {
    const list = [absence('p1', '20270102', '20270105'), absence('p1', '20270104', '20270120')];
    expect(absenceOn(list, 'p1', '20270104')).toBe(list[1]);
    expect(absenceOn([list[1], list[0]], 'p1', '20270104')).toBe(list[1]);
  });

  it('ignores case and answers undefined for an empty key', () => {
    const list = [absence('AbC1', '20270102', '20270114'), absence('', '20270102', '20270114')];
    expect(absenceOn(list, 'abc1', '20270103')).toBe(list[0]);
    expect(absenceOn(list, '', '20270103')).toBeUndefined();
    expect(absenceOn(list, undefined, '20270103')).toBeUndefined();
  });
});

describe('absencesBetween', () => {
  it('finds absences touching a period by one day', () => {
    const list = [absence('p1', '20270102', '20270114')];
    expect(absencesBetween(list, 'p1', '20270114', '20270120')).toEqual(list);
    expect(absencesBetween(list, 'p1', '20261220', '20270102')).toEqual(list);
    expect(absencesBetween(list, 'p1', '20270115', '20270120')).toEqual([]);
    expect(absencesBetween(list, undefined, '20270102', '20270114')).toEqual([]);
  });
});

describe('absenceForTask', () => {
  it('warns for a task due during an absence or before the return', () => {
    const list = [absence('p1', '20270102', '20270114')];
    expect(absenceForTask(list, 'p1', '20270110', '20261220')).toBe(list[0]); // due while away, away later
    expect(absenceForTask(list, 'p1', '20270101', '20270103')).toBe(list[0]); // overdue, away today
    expect(absenceForTask(list, 'p1', '', '20270103')).toBe(list[0]); // no due date, away today
    expect(absenceForTask(list, 'p1', '20270120', '20270103')).toBeUndefined(); // due after the return
    expect(absenceForTask(list, 'p1', '', '20261220')).toBeUndefined();
  });
});

describe('filterAbsences', () => {
  const list = [
    absence('p1', '20270110', '20270112', 'Anna', 'Muster'),
    absence('p2', '20270102', '20270105', 'Beat', 'Keller'),
  ];
  const keys = (result: AbsenceModel[]) => result.map((a) => a.personKey);

  it('filters by name, day and group, sorted by start', () => {
    expect(keys(filterAbsences(list, { searchTerm: '', date: '' }))).toEqual(['p2', 'p1']);
    expect(keys(filterAbsences(list, { searchTerm: 'ann', date: '' }))).toEqual(['p1']);
    expect(keys(filterAbsences(list, { searchTerm: '', date: '20270103' }))).toEqual(['p2']);
    expect(keys(filterAbsences(list, { searchTerm: '', date: '', personKeys: new Set(['P1']) }))).toEqual(['p1']);
    expect(keys(list)).toEqual(['p1', 'p2']); // the input is not reordered
  });

  it('sorts absences with the same start by name', () => {
    const same = [absence('p1', '20270102', '20270105', 'Beat', 'Keller'), absence('p2', '20270102', '20270105', 'Anna', 'Muster')];
    expect(keys(filterAbsences(same, { searchTerm: '', date: '' }))).toEqual(['p2', 'p1']);
  });
});

describe('newAbsence', () => {
  it('starts today with an open end and the default reason', () => {
    const result = newAbsence('scs', avatar('p1', 'Anna', 'Muster'), 'admin1', '20270103');
    expect(result).toMatchObject({
      tenants: ['scs'], personKey: 'p1', createdByKey: 'admin1', fromDate: '20270103', toDate: '', reason: 'Abwesend',
    });
    expect(result.person?.name2).toBe('Muster');
  });
});

describe('getAbsenceIndex', () => {
  it('keeps the reason out of the search index', () => {
    const index = getAbsenceIndex({ ...absence('p1', '20270102', '20270114'), reason: 'Spital' });
    expect(index).toContain('Anna Muster');
    expect(index.toLowerCase()).not.toContain('spital');
  });
});

describe('fill', () => {
  it('replaces every placeholder and keeps an unknown one', () => {
    expect(fill('{a} und {a}, {b}', { a: '1' })).toBe('1 und 1, {b}');
  });

  it('takes a value literally', () => {
    expect(fill('{name}', { name: '$& {to}' })).toBe('$& {to}');
  });
});

describe('fillAbsenceText', () => {
  it('fills name and dates', () => {
    expect(fillAbsenceText('{name} ist vom {from} bis {to} abwesend', absence('p1', '20270102', '20270114')))
      .toBe('Anna Muster ist vom 02.01.2027 bis 14.01.2027 abwesend');
  });

  it('is empty while the text is not loaded', () => {
    expect(fillAbsenceText('', absence('p1', '20270102', '20270114'))).toBe('');
  });
});
