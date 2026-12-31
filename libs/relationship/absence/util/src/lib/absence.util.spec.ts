import { describe, expect, it } from 'vitest';

import { AbsenceModel, AvatarInfo, Roles, UserModel } from '@okr/shared-models';

import {
  absenceDateFilter, absenceForTask, absenceOn, absencesBetween, currentAbsences, fillAbsenceText, filterAbsences, getAbsenceIndex, isAbsenceEnabledIn, isOwnAbsence, isPastAbsence,
  mayChangeAbsence, mayEnterForOthers, newAbsence, sortOwnAbsences,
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

describe('isPastAbsence', () => {
  it('is past from the day after the last one', () => {
    expect(isPastAbsence(absence('p1', '20270102', '20270114'), '20270114')).toBe(false);
    expect(isPastAbsence(absence('p1', '20270102', '20270114'), '20270115')).toBe(true);
  });
});

describe('currentAbsences', () => {
  it('drops what ended before today and keeps what ends today or starts later', () => {
    const list = [absence('p1', '20270101', '20270102'), absence('p2', '20270101', '20270103'), absence('p3', '20270110', '20270114')];
    expect(currentAbsences(list, '20270103').map((a) => a.personKey)).toEqual(['p2', 'p3']);
  });
});

describe('absenceDateFilter', () => {
  it('takes today and later days, and refuses an earlier one', () => {
    expect(absenceDateFilter('20270103', '20270103')).toBe('20270103');
    expect(absenceDateFilter('20270114', '20270103')).toBe('20270114');
    expect(absenceDateFilter('20270102', '20270103')).toBe('');
    expect(absenceDateFilter('', '20270103')).toBe('');
  });
});

describe('sortOwnAbsences', () => {
  it('lists current and future ones by start, then past ones, newest first', () => {
    const oldest = absence('p1', '20260101', '20260105');
    const recent = absence('p1', '20261201', '20261224');
    const current = absence('p1', '20261230', '20270114');
    const future = absence('p1', '20270301', '20270302');
    const list = [oldest, recent, future, current];
    expect(sortOwnAbsences(list, '20270103')).toEqual([current, future, recent, oldest]);
    expect(list).toEqual([oldest, recent, future, current]); // the input is not reordered
  });
});

describe('mayChangeAbsence', () => {
  const user = (personKey: string, roles: Roles = { registered: true }): UserModel =>
    ({ ...new UserModel('scs'), personKey, roles });
  const own = absence('AbC1', '20270102', '20270114');

  it('allows the person themself, whatever the case of the key', () => {
    expect(mayChangeAbsence(own, user('abc1'))).toBe(true);
    expect(mayChangeAbsence(own, user('p2'))).toBe(false);
  });

  it('allows privileged and memberAdmin, but no other role', () => {
    expect(mayChangeAbsence(own, user('p2', { privileged: true }))).toBe(true);
    expect(mayChangeAbsence(own, user('p2', { memberAdmin: true }))).toBe(true);
    expect(mayChangeAbsence(own, user('p2', { eventAdmin: true }))).toBe(false);
  });

  it('refuses without a user, and an empty key matches nobody', () => {
    expect(mayChangeAbsence(own, undefined)).toBe(false);
    expect(mayChangeAbsence(absence('', '20270102', '20270114'), user(''))).toBe(false);
  });
});

describe('mayEnterForOthers', () => {
  const user = (roles: Roles) => ({ personKey: 'p1', roles }) as UserModel;

  it('allows privileged and memberAdmin only', () => {
    expect(mayEnterForOthers(user({ privileged: true }))).toBe(true);
    expect(mayEnterForOthers(user({ memberAdmin: true }))).toBe(true);
    expect(mayEnterForOthers(user({ registered: true, eventAdmin: true }))).toBe(false);
    expect(mayEnterForOthers(undefined)).toBe(false);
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

describe('fillAbsenceText', () => {
  it('fills name and dates', () => {
    expect(fillAbsenceText('{name} ist vom {from} bis {to} abwesend', absence('p1', '20270102', '20270114')))
      .toBe('Anna Muster ist vom 02.01.2027 bis 14.01.2027 abwesend');
  });

  it('is empty while the text is not loaded', () => {
    expect(fillAbsenceText('', absence('p1', '20270102', '20270114'))).toBe('');
  });
});

describe('isOwnAbsence', () => {
  it('compares the person, never the roles, and needs a person key', () => {
    const user = (personKey: string, roles: Roles = {}) => ({ personKey, roles }) as UserModel;
    const own = absence('p1', '20270102', '20270114');
    expect(isOwnAbsence(own, user('P1'))).toBe(true);
    expect(isOwnAbsence(own, user('p2', { admin: true, privileged: true }))).toBe(false);
    expect(isOwnAbsence(absence('', '20270102', '20270114'), user(''))).toBe(false);
    expect(isOwnAbsence(own, undefined)).toBe(false);
  });
});
