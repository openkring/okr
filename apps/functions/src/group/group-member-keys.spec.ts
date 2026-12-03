import { describe, expect, it } from 'vitest';

import { affectedGroupKeys, groupMemberKeys, groupsToReconcile } from './group-member-keys';

const TODAY = '20261203';
const person = { orgModelType: 'group', memberModelType: 'person', isArchived: false, dateOfExit: '' } as const;

describe('groupMemberKeys', () => {
  it('keeps active members only, drops empty and duplicate keys, sorts', () => {
    const keys = groupMemberKeys(
      [
        { ...person, memberKey: 'pB', dateOfExit: TODAY }, // exit today: still active
        { ...person, memberKey: 'pA' }, // no exit
        { ...person, memberKey: 'pC', dateOfExit: '20261202' }, // exited yesterday
        { ...person, memberKey: 'pD', isArchived: true },
        { ...person, memberKey: 'pE', memberModelType: 'org' },
        { ...person, memberKey: '' },
        { ...person, memberKey: 'pA' },
      ],
      TODAY,
    );
    expect(keys).toEqual(['pA', 'pB']);
  });

  it('keeps the exact case (two keys differing in case stay two keys)', () => {
    expect(groupMemberKeys([{ ...person, memberKey: 'pab' }, { ...person, memberKey: 'PaB' }], TODAY)).toEqual(['PaB', 'pab']);
  });

  it('treats a missing dateOfExit as no exit', () => {
    expect(groupMemberKeys([{ ...person, memberKey: 'pA', dateOfExit: undefined as never }], TODAY)).toEqual(['pA']);
  });

  it('returns [] for no memberships', () => {
    expect(groupMemberKeys([], TODAY)).toEqual([]);
  });
});

describe('affectedGroupKeys', () => {
  it('create in a group → that group', () => {
    expect(affectedGroupKeys(undefined, { orgKey: 'g1', orgModelType: 'group' })).toEqual(['g1']);
  });
  it('org membership → none', () => {
    expect(affectedGroupKeys(undefined, { orgKey: 'o1', orgModelType: 'org' })).toEqual([]);
  });
  it('moved g1 → g2 → both groups', () => {
    expect(affectedGroupKeys({ orgKey: 'g1', orgModelType: 'group' }, { orgKey: 'g2', orgModelType: 'group' })).toEqual(['g1', 'g2']);
  });
  it('update within the same group → that group once', () => {
    expect(affectedGroupKeys({ orgKey: 'g1', orgModelType: 'group' }, { orgKey: 'g1', orgModelType: 'group' })).toEqual(['g1']);
  });
  it('delete from g1 → g1', () => {
    expect(affectedGroupKeys({ orgKey: 'g1', orgModelType: 'group' }, undefined)).toEqual(['g1']);
  });
  it('ignores an empty orgKey', () => {
    expect(affectedGroupKeys({ orgKey: '', orgModelType: 'group' }, undefined)).toEqual([]);
  });
});

describe('groupsToReconcile', () => {
  it('returns the distinct group keys, skipping orgs', () => {
    expect(
      groupsToReconcile([
        { orgKey: 'g1', orgModelType: 'group' },
        { orgKey: 'g1', orgModelType: 'group' },
        { orgKey: 'o1', orgModelType: 'org' },
      ]),
    ).toEqual(['g1']);
  });
});
