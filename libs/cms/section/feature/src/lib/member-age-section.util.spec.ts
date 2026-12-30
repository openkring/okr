import { describe, expect, it } from 'vitest';
import { MembershipModel } from '@okr/shared-models';

import { buildAgeRows } from './member-age-section.util';

const TODAY = '20261231';

function member(overrides: Partial<MembershipModel> = {}): MembershipModel {
  return {
    ...new MembershipModel('test'),
    memberModelType: 'person', memberType: 'male', memberBirthYear: '1990',
    dateOfEntry: '20200101', dateOfExit: '99991231', relIsLast: true,
    ...overrides,
  };
}

function row(members: MembershipModel[], label: string, today = TODAY) {
  return buildAgeRows(members, today).find(r => r.label === label);
}

describe('buildAgeRows', () => {
  it('returns every age group and a Total row, all zero, without members', () => {
    const rows = buildAgeRows([], TODAY);
    expect(rows).toHaveLength(10);
    expect(rows[9]).toEqual({ label: 'Total', male: 0, female: 0, total: 0 });
  });

  it('groups by birth year and counts male and female separately', () => {
    const members = [member(), member({ memberType: 'female' }), member({ memberBirthYear: '1930' })];
    expect(row(members, '31–40')).toEqual({ label: '31–40', male: 1, female: 1, total: 2 });
    expect(row(members, '> 90')).toEqual({ label: '> 90', male: 1, female: 0, total: 1 });
    expect(row(members, 'Total')).toEqual({ label: 'Total', male: 2, female: 1, total: 3 });
  });

  it('puts the ages 19, 20, 30 and 31 into the right group', () => {
    const members = ['2007', '2006', '1996', '1995'].map(memberBirthYear => member({ memberBirthYear }));
    expect(row(members, '< 20')?.total).toBe(1);
    expect(row(members, '20–30')?.total).toBe(2);
    expect(row(members, '31–40')?.total).toBe(1);
  });

  it('takes the age from the year of the given day', () => {
    expect(row([member({ memberBirthYear: '2007' })], '20–30', '20270101')?.total).toBe(1);
  });

  it('skips members without a birth year, and orgs and groups', () => {
    const members = [
      member({ memberBirthYear: '' }),
      member({ memberBirthYear: undefined as unknown as string }),
      member({ memberModelType: 'org' }),
      member({ memberModelType: 'group' }),
    ];
    expect(row(members, 'Total')?.total).toBe(0);
  });

  it('skips ended memberships and those that have not started', () => {
    const members = [member({ dateOfExit: '20261231' }), member({ dateOfEntry: '20270101' })];
    expect(row(members, 'Total')?.total).toBe(0);
  });

  it('counts a member once on every day of a category change', () => {
    const members = [
      member({ dateOfExit: '20261231', relIsLast: false }),
      member({ dateOfEntry: '20270101' }),
    ];
    for (const today of ['20261230', '20261231', '20270101']) {
      expect(row(members, 'Total', today)?.total).toBe(1);
    }
  });
});
