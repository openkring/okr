import { describe, it, expect, vi } from 'vitest';
import { AddressModel, MembershipModel } from '@okr/shared-models';
import { END_FUTURE_DATE_STR } from '@okr/shared-constants';

import { analyseMemberDates, categoryChangeFindings, CategoryChangeTexts, exitYears, noTeamFindings, oldJuniorFindings, OldJuniorTexts, sortDateAnalysis, teamGroupKeys, vaultDatesByPerson } from './membership-report.util';

// membership.util pulls @okr/shared-util-angular, whose barrel needs I18nService.
vi.mock('@okr/shared-i18n', () => ({
  okrTranslate: vi.fn(),
  I18nService: class {},
}));

const juniorTexts: OldJuniorTexts = { detail: 'Jahrgang {birthYear}, {age} Jahre', nodob: 'Kein Geburtsjahr' };
const changeTexts: CategoryChangeTexts = { detail: '{date}: {oldCategory} -> {newCategory}' };

function membership(over: Partial<MembershipModel>): MembershipModel {
  const m = new MembershipModel('scs');
  m.okey = 'ms-1';
  m.memberKey = 'p/1';
  m.memberName1 = 'Anna';
  m.memberName2 = 'Muster';
  m.orgKey = 'scs';
  m.category = 'junior';
  m.relIsLast = true;
  m.dateOfExit = END_FUTURE_DATE_STR;
  m.memberBirthYear = '2006';
  return Object.assign(m, over);
}

describe('oldJuniorFindings', () => {
  it('reports a too old junior with name, birth year and age', () => {
    const result = oldJuniorFindings([membership({})], 'scs', '20260101', '20260615', juniorTexts);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('ms-1');
    expect(result[0].title).toBe('Anna Muster');
    expect(result[0].detail).toBe('Jahrgang 2006, 20 Jahre');
    expect(result[0].url).toBe('/person/p%2F1');
  });

  it('ignores juniors of another org', () => {
    expect(oldJuniorFindings([membership({ orgKey: 'srv' })], 'scs', '20260101', '20260615', juniorTexts)).toEqual([]);
  });

  it('ignores juniors that are not old enough', () => {
    expect(oldJuniorFindings([membership({ memberBirthYear: '2012' })], 'scs', '20260101', '20260615', juniorTexts)).toEqual([]);
  });

  it('reports a missing birth year with the nodob text', () => {
    const result = oldJuniorFindings([membership({ memberBirthYear: '' })], 'scs', '20260101', '20260615', juniorTexts);
    expect(result).toHaveLength(1);
    expect(result[0].detail).toBe('Kein Geburtsjahr');
  });

  it('returns [] for no memberships', () => {
    expect(oldJuniorFindings([], 'scs', '20260101', '20260615', juniorTexts)).toEqual([]);
  });

  it('ignores juniors that already left', () => {
    expect(oldJuniorFindings([membership({ dateOfExit: '20200630' })], 'scs', '20260101', '20260615', juniorTexts)).toEqual([]);
  });

  it('lists a junior leaving after today', () => {
    expect(oldJuniorFindings([membership({ dateOfExit: '20261231' })], 'scs', '20260101', '20260615', juniorTexts)).toHaveLength(1);
  });

  it('lists a junior with an empty exit date (none recorded)', () => {
    expect(oldJuniorFindings([membership({ dateOfExit: '' })], 'scs', '20260101', '20260615', juniorTexts)).toHaveLength(1);
  });

  it('lists a junior with an undefined exit date (legacy doc)', () => {
    expect(oldJuniorFindings([membership({ dateOfExit: undefined as unknown as string })], 'scs', '20260101', '20260615', juniorTexts)).toHaveLength(1);
  });

  it('counts the age by the year of the reference date', () => {
    const turns19In2027 = [membership({ memberBirthYear: '2008' })];
    expect(oldJuniorFindings(turns19In2027, 'scs', '20261231', '20260615', juniorTexts)).toEqual([]);
    const result = oldJuniorFindings(turns19In2027, 'scs', '20270101', '20260615', juniorTexts);
    expect(result.map(f => f.detail)).toEqual(['Jahrgang 2008, 19 Jahre']);
  });

  it('ignores a junior leaving before a later reference date, but not on that day', () => {
    const leaving = [membership({ dateOfExit: '20261231' })];
    expect(oldJuniorFindings(leaving, 'scs', '20270101', '20260615', juniorTexts)).toEqual([]);
    expect(oldJuniorFindings(leaving, 'scs', '20261231', '20260615', juniorTexts)).toHaveLength(1);
  });

  it('ignores a junior who left between the reference date and today', () => {
    expect(oldJuniorFindings([membership({ dateOfExit: '20260331' })], 'scs', '20260101', '20260615', juniorTexts)).toEqual([]);
  });

  it('lists a junior with an open exit', () => {
    expect(oldJuniorFindings([membership({ dateOfExit: END_FUTURE_DATE_STR })], 'scs', '20260101', '20260615', juniorTexts)).toHaveLength(1);
  });
});

describe('categoryChangeFindings', () => {
  const first = membership({ okey: 'a', order: 1, relIsLast: false, dateOfExit: '20250331', category: 'junior' });
  const second = membership({ okey: 'b', order: 2, relIsLast: true, category: 'active' });

  it('reports a category change in the given year', () => {
    const result = categoryChangeFindings([first, second], 'scs', '2025', changeTexts);
    expect(result).toHaveLength(1);
    expect(result[0].title).toBe('Anna Muster');
    expect(result[0].detail).toBe('20250331: junior -> active');
    expect(result[0].url).toBe('/person/p%2F1');
  });

  it('reports nothing for another year', () => {
    expect(categoryChangeFindings([first, second], 'scs', '2024', changeTexts)).toEqual([]);
  });

  it('returns [] for no memberships', () => {
    expect(categoryChangeFindings([], 'scs', '2025', changeTexts)).toEqual([]);
  });
});

describe('exitYears', () => {
  it('lists the distinct exit years of the org, newest first', () => {
    const list = [
      membership({ dateOfExit: '20240101' }),
      membership({ dateOfExit: '20250331' }),
      membership({ dateOfExit: '20250601' }),
      membership({ dateOfExit: '20190101', orgKey: 'srv' }),
      membership({ dateOfExit: END_FUTURE_DATE_STR }),
    ];
    expect(exitYears(list, 'scs')).toEqual(['2025', '2024']);
  });

  it('returns [] for no memberships', () => {
    expect(exitYears([], 'scs')).toEqual([]);
  });
});

describe('teamGroupKeys', () => {
  it('takes only groups whose tags contain exactly «team», ignoring case and spaces', () => {
    const keys = teamGroupKeys([
      { okey: 'g1', tags: 'team' },
      { okey: 'g2', tags: 'junior, Team' },
      { okey: 'g3', tags: 'teamlead' },
      { okey: 'g4', tags: '' },
      { okey: 'g5' },
    ]);
    expect([...keys]).toEqual(['g1', 'g2']);
  });
});

describe('noTeamFindings', () => {
  const texts = { detail: 'Jahrgang {birthYear}' };
  const today = '20261222';
  const active = (over: Partial<MembershipModel>) => membership({ state: 'active', category: 'active', ...over });
  const inGroup = (memberKey: string, orgKey: string, over: Partial<MembershipModel> = {}) =>
    membership({ okey: `gm-${memberKey}-${orgKey}`, memberKey, orgKey, orgModelType: 'group', state: 'active', ...over });

  it('lists an active member without any team membership, with name, birth year and link', () => {
    const result = noTeamFindings([active({})], 'scs', new Set(['t1']), today, texts);
    expect(result).toEqual([{ id: 'ms-1', title: 'Anna Muster', detail: 'Jahrgang 2006', url: '/person/p%2F1' }]);
  });

  it('drops a member who is in a team group', () => {
    const result = noTeamFindings([active({}), inGroup('p/1', 't1')], 'scs', new Set(['t1']), today, texts);
    expect(result).toEqual([]);
  });

  it('keeps a member whose only group is not a team', () => {
    const result = noTeamFindings([active({}), inGroup('p/1', 'board')], 'scs', new Set(['t1']), today, texts);
    expect(result).toHaveLength(1);
  });

  it('keeps a member whose team membership has ended, drops one ending today or later', () => {
    const ended = noTeamFindings([active({}), inGroup('p/1', 't1', { dateOfExit: '20261221' })], 'scs', new Set(['t1']), today, texts);
    expect(ended).toHaveLength(1);
    const endsToday = noTeamFindings([active({}), inGroup('p/1', 't1', { dateOfExit: today })], 'scs', new Set(['t1']), today, texts);
    expect(endsToday).toEqual([]);
  });

  it('ignores passive members, orgs as members, ended memberships and other orgs', () => {
    const result = noTeamFindings([
      active({ okey: 'a', memberKey: 'p/a', state: 'passive' }),
      active({ okey: 'b', memberKey: 'p/b', memberModelType: 'org' }),
      active({ okey: 'c', memberKey: 'p/c', relIsLast: false, dateOfExit: '20251231' }),
      active({ okey: 'd', memberKey: 'p/d', orgKey: 'other' }),
    ], 'scs', new Set(['t1']), today, texts);
    expect(result).toEqual([]);
  });

  it('ignores a last membership that has ended although its state is still active', () => {
    const result = noTeamFindings([active({ relIsLast: true, dateOfExit: '20251231' })], 'scs', new Set(), today, texts);
    expect(result).toEqual([]);
  });

  it('takes the current membership, not the planned one, when a category change is ahead', () => {
    const result = noTeamFindings([
      active({ okey: 'next', dateOfEntry: '20270101', relIsLast: true }),
      active({ okey: 'now', dateOfExit: '20261231', relIsLast: false }),
    ], 'scs', new Set(), today, texts);
    expect(result.map(f => f.id)).toEqual(['now']);
  });

  it('lists everyone active when the tenant has no team group yet', () => {
    const result = noTeamFindings([active({}), active({ okey: 'ms-2', memberKey: 'p/2', memberName1: 'Beat', memberName2: 'Aebi' })], 'scs', new Set(), today, texts);
    expect(result.map(f => f.title)).toEqual(['Beat Aebi', 'Anna Muster']);
  });

  it('omits the detail without a birth year', () => {
    const result = noTeamFindings([active({ memberBirthYear: '' })], 'scs', new Set(), today, texts);
    expect(result[0].detail).toBeUndefined();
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

describe('analyseMemberDates', () => {
  const none = new Map<string, string>();
  const today = '20261231';
  const base = { memberModelType: 'person' as const, dateOfEntry: '20200101', order: 1 };

  it('finds current members by date of birth, both limits included, once per person', () => {
    const ms = [
      membership({ ...base, okey: 'a', memberKey: 'p1' }),
      membership({ ...base, okey: 'b', memberKey: 'p1' }),
      membership({ ...base, okey: 'c', memberKey: 'p2' }),
      membership({ ...base, okey: 'd', memberKey: 'p3' }),
      membership({ ...base, okey: 'e', memberKey: 'left', dateOfExit: '20250101' }),
      membership({ ...base, okey: 'f', memberKey: 'future', dateOfEntry: '20270101' }),
      membership({ ...base, okey: 'g', memberKey: 'unknown' }),
    ];
    const dob = new Map([['p1', '19800101'], ['p2', '19801231'], ['p3', '19810101'], ['left', '19800601'], ['future', '19800601']]);
    const result = analyseMemberDates(ms, 'scs', 'birth', '19800101', '19801231', dob, today);
    expect(result.rows.map(r => r.id)).toEqual(['p1', 'p2']);
    expect(result.withoutDate).toBe(1);
  });

  it('finds deceased former members and counts those without a complete date', () => {
    const ms = [
      membership({ ...base, okey: 'a', memberKey: 'p1', dateOfExit: '20240505' }),
      membership({ ...base, okey: 'b', memberKey: 'p2', dateOfExit: '20240505', memberIsDeceased: true }),
      membership({ ...base, okey: 'c', memberKey: 'alive' }),
    ];
    const result = analyseMemberDates(ms, 'scs', 'death', '20240101', '20241231', new Map([['p1', '20240504']]), today);
    expect(result.rows.map(r => r.personKey)).toEqual(['p1']);
    expect(result.withoutDate).toBe(1);
  });

  it('counts only the first membership as entry and only the last closed one as exit', () => {
    const ms = [
      membership({ ...base, okey: 'first', dateOfEntry: '20240101', dateOfExit: '20250630', relIsLast: false }),
      membership({ ...base, okey: 'second', dateOfEntry: '20250701', dateOfExit: '20261130', order: 2 }),
      membership({ ...base, okey: 'open', memberKey: 'p2', dateOfEntry: '20250101' }),
    ];
    const run = (kind: 'entry' | 'exit') => analyseMemberDates(ms, 'scs', kind, '20240101', '99991231', none, today).rows.map(r => r.id);
    expect(run('entry')).toEqual(['first', 'open']);
    expect(run('exit')).toEqual(['second']);
  });

  it('ignores other orgs and members that are no persons', () => {
    const ms = [
      membership({ ...base, okey: 'a', orgKey: 'srv' }),
      membership({ ...base, okey: 'b', memberModelType: 'org' }),
    ];
    expect(analyseMemberDates(ms, 'scs', 'entry', '20000101', '20301231', none, today)).toEqual({ rows: [], withoutDate: 0 });
  });
});

describe('sortDateAnalysis', () => {
  const row = (id: string, firstName: string, lastName: string, date: string) => ({ id, personKey: id, firstName, lastName, date });
  const rows = [row('1', 'Zoe', 'Bay', '20200101'), row('2', 'Anna', 'Äbi', '20210101'), row('3', 'Carl', 'Bay', '20200101')];
  const ids = (field: 'firstName' | 'lastName' | 'date', asc: boolean) => sortDateAnalysis(rows, field, asc).map(r => r.id);

  it('sorts by every column in both directions, ties by name', () => {
    expect(ids('firstName', true)).toEqual(['2', '3', '1']);
    expect(ids('firstName', false)).toEqual(['1', '3', '2']);
    expect(ids('lastName', true)).toEqual(['2', '3', '1']);
    expect(ids('date', true)).toEqual(['3', '1', '2']);
    expect(ids('date', false)).toEqual(['2', '3', '1']);
  });

  it('leaves the input as it is', () => {
    sortDateAnalysis(rows, 'date', false);
    expect(rows.map(r => r.id)).toEqual(['1', '2', '3']);
  });
});
