import { describe, expect, it } from 'vitest';

import { affectedGroupKeys, groupMemberKeys, groupMemberKeysChanged, groupsToReconcile, groupTenantsChanged, reconcileWindowStart } from './group-member-keys';

const TODAY = '20261203';
const T1 = ['t1'];
const person = { orgModelType: 'group', memberModelType: 'person', isArchived: false, dateOfExit: '', tenants: T1 } as const;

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
      T1,
    );
    expect(keys).toEqual(['pA', 'pB']);
  });

  it('keeps the exact case (two keys differing in case stay two keys)', () => {
    expect(groupMemberKeys([{ ...person, memberKey: 'pab' }, { ...person, memberKey: 'PaB' }], TODAY, T1)).toEqual(['PaB', 'pab']);
  });

  it('treats a missing dateOfExit as no exit', () => {
    expect(groupMemberKeys([{ ...person, memberKey: 'pA', dateOfExit: undefined as never }], TODAY, T1)).toEqual(['pA']);
  });

  it('returns [] for no memberships', () => {
    expect(groupMemberKeys([], TODAY, T1)).toEqual([]);
  });

  it('drops a membership of another tenant', () => {
    expect(groupMemberKeys([{ ...person, memberKey: 'pX', tenants: ['t2'] }], TODAY, T1)).toEqual([]);
  });

  it('keeps a membership that shares one of its tenants with the group', () => {
    expect(groupMemberKeys([{ ...person, memberKey: 'pA', tenants: ['t1', 't2'] }], TODAY, T1)).toEqual(['pA']);
  });

  it('drops a membership without tenants', () => {
    expect(groupMemberKeys([{ ...person, memberKey: 'pA', tenants: undefined as never }], TODAY, T1)).toEqual([]);
    expect(groupMemberKeys([{ ...person, memberKey: 'pA', tenants: [] }], TODAY, T1)).toEqual([]);
  });

  it('counts nobody when the group has no tenants', () => {
    expect(groupMemberKeys([{ ...person, memberKey: 'pA' }], TODAY, undefined)).toEqual([]);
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

describe('reconcileWindowStart', () => {
  it('is today minus 7 days, across a month boundary', () => {
    expect(reconcileWindowStart('20261203')).toBe('20261126');
  });
});

describe('groupsToReconcile', () => {
  it('returns the distinct group keys, skipping orgs', () => {
    expect(
      groupsToReconcile(
        [
          { orgKey: 'g1', orgModelType: 'group', dateOfExit: '20261202' },
          { orgKey: 'g1', orgModelType: 'group', dateOfExit: '20261201' },
          { orgKey: 'o1', orgModelType: 'org', dateOfExit: '20261202' },
        ],
        TODAY,
      ),
    ).toEqual(['g1']);
  });

  it('catches up on exits up to 7 days back (missed nightly runs)', () => {
    expect(
      groupsToReconcile(
        [
          { orgKey: 'g1', orgModelType: 'group', dateOfExit: '20261126' }, // window start: included
          { orgKey: 'g2', orgModelType: 'group', dateOfExit: '20261125' }, // before the window
          { orgKey: 'g3', orgModelType: 'group', dateOfExit: TODAY }, // still active today
          { orgKey: 'g4', orgModelType: 'group', dateOfExit: '' },
        ],
        TODAY,
      ),
    ).toEqual(['g1']);
  });
});

describe('groupTenantsChanged', () => {
  it('is true when a tenant is added, removed or replaced', () => {
    expect(groupTenantsChanged({ tenants: ['t1'] }, { tenants: ['t1', 't2'] })).toBe(true);
    expect(groupTenantsChanged({ tenants: ['t1', 't2'] }, { tenants: ['t2'] })).toBe(true);
    expect(groupTenantsChanged({ tenants: ['t1'] }, { tenants: ['t2'] })).toBe(true);
    expect(groupTenantsChanged({}, { tenants: ['t1'] })).toBe(true);
  });

  it('ignores order and duplicates', () => {
    expect(groupTenantsChanged({ tenants: ['t1', 't2'] }, { tenants: ['t2', 't1'] })).toBe(false);
    expect(groupTenantsChanged({ tenants: ['t1', 't1'] }, { tenants: ['t1'] })).toBe(false);
  });

  it('is false for the mirror\'s own write (tenants unchanged)', () => {
    expect(groupTenantsChanged({ tenants: ['t1'], memberKeys: [] }, { tenants: ['t1'], memberKeys: ['pA'] })).toBe(false);
  });

  it('is false on create and delete', () => {
    expect(groupTenantsChanged(undefined, { tenants: ['t1'] })).toBe(false);
    expect(groupTenantsChanged({ tenants: ['t1'] }, undefined)).toBe(false);
  });
});

describe('groupMemberKeysChanged', () => {
  it('is true when a key is added, removed or replaced', () => {
    expect(groupMemberKeysChanged({ memberKeys: ['pA'] }, { memberKeys: ['pA', 'pB'] })).toBe(true);
    expect(groupMemberKeysChanged({ memberKeys: ['pA', 'pB'] }, { memberKeys: ['pB'] })).toBe(true);
    expect(groupMemberKeysChanged({}, { memberKeys: ['pA'] })).toBe(true);
  });

  it('ignores order, duplicates and other fields', () => {
    expect(groupMemberKeysChanged({ memberKeys: ['pA', 'pB'] }, { memberKeys: ['pB', 'pA'] })).toBe(false);
    expect(groupMemberKeysChanged({ memberKeys: ['pA'], name: 'a' }, { memberKeys: ['pA', 'pA'], name: 'b' })).toBe(false);
    expect(groupMemberKeysChanged({}, { memberKeys: [] })).toBe(false);
  });

  it('is false on create and delete', () => {
    expect(groupMemberKeysChanged(undefined, { memberKeys: ['pA'] })).toBe(false);
    expect(groupMemberKeysChanged({ memberKeys: ['pA'] }, undefined)).toBe(false);
  });
});
