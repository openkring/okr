import { describe, expect, it } from 'vitest';
import { type AvatarInfo, PrivacyUsage, ResponsibilityModel } from '@okr/shared-models';
import type { Firestore } from 'firebase-admin/firestore';
import { currentHolder, firestoreTargetReader, resolveTargets, targetsHash, type TargetReader } from './alias-targets';

const avatar = (key: string, modelType: AvatarInfo['modelType'] = 'person'): AvatarInfo => ({ key, name1: '', name2: '', modelType, type: '', subType: '', label: '' });

const role = (patch: Partial<ResponsibilityModel>): ResponsibilityModel =>
  Object.assign(new ResponsibilityModel('t'), { responsibleAvatar: avatar('resp') }, patch);

const TODAY = '20261129';

describe('currentHolder', () => {
  it('delegate inside its window wins', () => {
    const r = role({ delegateAvatar: avatar('del'), delegateValidFrom: '20261101', delegateValidTo: '20261231' });
    expect(currentHolder(r, TODAY)?.key).toBe('del');
  });
  it('delegate window over falls back to responsible', () => {
    const r = role({ delegateAvatar: avatar('del'), delegateValidFrom: '20260101', delegateValidTo: '20260601' });
    expect(currentHolder(r, TODAY)?.key).toBe('resp');
  });
  it('no delegate gives responsible', () => {
    expect(currentHolder(role({}), TODAY)?.key).toBe('resp');
  });
  it('validTo in the past gives undefined', () => {
    expect(currentHolder(role({ validFrom: '20200101', validTo: '20260101' }), TODAY)).toBeUndefined();
  });
  it('validTo === today gives undefined (exclusive end)', () => {
    expect(currentHolder(role({ validFrom: '20200101', validTo: TODAY }), TODAY)).toBeUndefined();
  });
  it('validFrom in the future gives undefined', () => {
    expect(currentHolder(role({ validFrom: '20261201' }), TODAY)).toBeUndefined();
  });
  it('archived gives undefined', () => {
    expect(currentHolder(role({ isArchived: true }), TODAY)).toBeUndefined();
  });
});

const reader = (over: Partial<TargetReader> = {}): TargetReader => ({
  favouriteEmail: async (k, _t) => `${k}@x.ch`,
  groupMembers: async () => [],
  groupAlias: async () => undefined,
  ...over,
});

describe('resolveTargets', () => {
  it('person gives the favourite email', async () => {
    expect(await resolveTargets(reader(), avatar('anna'), 't', TODAY)).toEqual(['anna@x.ch']);
  });
  it('person without email gives empty', async () => {
    expect(await resolveTargets(reader({ favouriteEmail: async () => undefined }), avatar('anna'), 't', TODAY)).toEqual([]);
  });
  it('no holder gives empty', async () => {
    expect(await resolveTargets(reader(), undefined, 't', TODAY)).toEqual([]);
  });
  it('group with managed alias gives the alias', async () => {
    const r = reader({ groupAlias: async () => 'Vorstand@x.ch' });
    expect(await resolveTargets(r, avatar('g', 'group'), 't', TODAY)).toEqual(['vorstand@x.ch']);
  });
  it('group without alias gives members minus Protected', async () => {
    const r = reader({
      groupMembers: async () => [
        { personKey: 'a', usageEmail: PrivacyUsage.Public },
        { personKey: 'b', usageEmail: PrivacyUsage.Protected },
        { personKey: 'c' },
        { personKey: 'd', usageEmail: PrivacyUsage.Restricted },
      ],
    });
    expect(await resolveTargets(r, avatar('g', 'group'), 't', TODAY)).toEqual(['a@x.ch', 'c@x.ch', 'd@x.ch']);
  });
  it('lower-cases, de-duplicates and sorts', async () => {
    const r = reader({
      groupMembers: async () => [{ personKey: 'p1' }, { personKey: 'p2' }, { personKey: 'p3' }],
      favouriteEmail: async (k) => ({ p1: 'B@x.ch', p2: 'a@x.ch', p3: 'b@x.ch' })[k],
    });
    expect(await resolveTargets(r, avatar('g', 'group'), 't', TODAY)).toEqual(['a@x.ch', 'b@x.ch']);
  });
});

describe('targetsHash', () => {
  it('ignores order and case', () => {
    expect(targetsHash(['b', 'a'])).toBe(targetsHash(['a', 'B']));
    expect(targetsHash(['a'])).not.toBe(targetsHash(['a', 'b']));
  });
});

describe('firestoreTargetReader.groupMembers', () => {
  it('drops memberships whose dateOfExit is before today', async () => {
    const memberships = [
      { memberKey: 'a', isArchived: false, dateOfExit: '' },
      { memberKey: 'b', isArchived: false, dateOfExit: '20260101' },
    ];
    const query: Record<string, unknown> = {};
    query['where'] = () => query;
    query['orderBy'] = () => query;
    query['get'] = async () => ({ docs: memberships.map((m) => ({ data: () => m })) });
    const db = {
      collection: (name: string) => (name === 'memberships' ? query : { doc: (id: string) => ({ id }) }),
      getAll: async (...refs: { id: string }[]) => refs.map((r) => ({ id: r.id, data: () => ({ usageEmail: PrivacyUsage.Public }) })),
    } as unknown as Firestore;
    const members = await firestoreTargetReader(db).groupMembers('g', 't', TODAY);
    expect(members.map((m) => m.personKey)).toEqual(['a']);
  });
});
