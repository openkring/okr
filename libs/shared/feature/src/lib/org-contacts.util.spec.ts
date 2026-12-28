import { describe, expect, it } from 'vitest';

import { CategoryListModel, PersonModel, WorkrelModel } from '@okr/shared-models';

import { groupOrgContacts } from './org-contacts.util';

const TODAY = '20261229';
const persons = ['a', 'b', 'c'].map(okey => Object.assign(new PersonModel('t'), { okey }));

function rel(subjectKey: string, objectKey: string, values: Partial<WorkrelModel> = {}): WorkrelModel {
  return Object.assign(new WorkrelModel('t'), { subjectKey, objectKey, subjectName2: subjectKey, validTo: '99991231' }, values);
}
function keys(workrels: WorkrelModel[]): string[] {
  return (groupOrgContacts(workrels, persons, undefined, TODAY).get('o') ?? []).map(c => c.person.okey);
}

describe('groupOrgContacts', () => {
  it('groups the persons by org', () => {
    const contacts = groupOrgContacts([rel('a', 'o'), rel('b', 'p'), rel('a', 'p')], persons, undefined, TODAY);
    expect(contacts.get('o')?.map(c => c.person.okey)).toEqual(['a']);
    expect(contacts.get('p')?.map(c => c.person.okey)).toEqual(['a', 'b']);
  });

  it('keeps only active relationships that are valid today', () => {
    expect(keys([rel('a', 'o', { validTo: '20261201' }), rel('b', 'o', { validFrom: '20270101' }), rel('c', 'o', { state: 'applied' })])).toEqual([]);
    expect(keys([rel('a', 'o', { validFrom: '20200101', validTo: '20271231' })])).toEqual(['a']);
  });

  it('reads a missing end date or state as open-ended and active', () => {
    expect(keys([rel('a', 'o', { validFrom: '20200101', validTo: '' })])).toEqual(['a']);
    expect(keys([rel('a', 'o', { validFrom: undefined, validTo: undefined, state: undefined })])).toEqual(['a']);
  });

  it('ignores orgs as subject and persons who are not offered', () => {
    expect(keys([rel('a', 'o', { subjectModelType: 'org' }), rel('unknown', 'o')])).toEqual([]);
  });

  it('sorts by order, then by name', () => {
    expect(keys([rel('c', 'o', { order: 1 }), rel('b', 'o', { order: 1 }), rel('a', 'o', { order: 2 })])).toEqual(['b', 'c', 'a']);
  });

  it('lists a person once with all functions; without a function the type is shown', () => {
    const types = Object.assign(new CategoryListModel('t'), { name: 'workrel_type', i18n: '@relationship/workrel/feature', translateItems: true });
    const workrels = [rel('a', 'o', { label: ' CEO ' }), rel('a', 'o', { label: 'CEO' }), rel('a', 'o', { type: 'volunteer' }), rel('a', 'o', { type: 'custom' })];
    expect(groupOrgContacts(workrels, persons, types, TODAY).get('o')).toEqual([
      { person: persons[0], functions: ['CEO', '@relationship/workrel/feature.workrel_type.volunteer.label'] },
    ]);
  });
});
