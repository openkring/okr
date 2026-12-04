import { beforeEach, describe, expect, it, vi } from 'vitest';

// Minimal in-memory stand-in for the Admin SDK: groups by id, memberships queried by
// `where(field, op, value)`, and a transaction whose update() is recorded.
type Doc = Record<string, unknown>;
const state = vi.hoisted(() => ({
  groups: {} as Record<string, Record<string, unknown>>,
  memberships: [] as Record<string, unknown>[],
  updates: [] as { id: string; data: Record<string, unknown> }[],
}));

vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('firebase-admin/firestore', () => {
  const snap = (data: Doc | undefined) => ({ exists: data !== undefined, data: () => data, get: (f: string) => data?.[f] });
  const match = (d: Doc, filters: [string, string, unknown][]) =>
    filters.every(([f, op, v]) => {
      const x = d[f] as string;
      if (op === '==') return x === v;
      if (op === '>=') return typeof x === 'string' && x >= (v as string);
      if (op === '<') return typeof x === 'string' && x < (v as string);
      throw new Error('op ' + op);
    });
  const query = (filters: [string, string, unknown][]) => ({
    kind: 'query',
    where: (f: string, op: string, v: unknown) => query([...filters, [f, op, v]]),
    get: async () => queryResult(filters),
    filters,
  });
  const queryResult = (filters: [string, string, unknown][]) => {
    const docs = state.memberships.filter((m) => match(m, filters)).map((m) => ({ data: () => m }));
    return { docs, size: docs.length };
  };
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => ({ kind: 'doc', name, id }),
      where: (f: string, op: string, v: unknown) => query([[f, op, v]]),
    }),
    runTransaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const pending: { id: string; data: Doc }[] = [];
      const tx = {
        get: async (ref: { kind: string; id?: string; filters?: [string, string, unknown][] }) =>
          ref.kind === 'doc' ? snap(state.groups[ref.id as string]) : queryResult(ref.filters ?? []),
        update: (ref: { id: string }, data: Doc) => pending.push({ id: ref.id, data }),
      };
      const result = await fn(tx);
      state.updates.push(...pending);
      return result;
    },
  };
  return { getFirestore: () => db };
});

import { handleGroupMemberKeys, handleGroupWriteMemberKeys, recomputeGroupMemberKeys, runGroupMemberKeysReconcile } from './group-member-keys.handler';
import { DateFormat, addDuration, getTodayStr } from '@okr/shared-util-core';

const TODAY = '20261203';
const member = (memberKey: string, orgKey: string, over: Doc = {}) => ({
  memberKey, orgKey, orgModelType: 'group', memberModelType: 'person', isArchived: false, dateOfExit: '', tenants: ['t1'], ...over,
});

beforeEach(() => {
  state.groups = {};
  state.memberships = [];
  state.updates = [];
});

describe('recomputeGroupMemberKeys', () => {
  it('writes memberKeys when they changed', async () => {
    state.groups['g1'] = { tenants: ['t1'] };
    state.memberships = [member('pB', 'g1'), member('pA', 'g1'), member('pX', 'g1', { tenants: ['t2'] }), member('pZ', 'g2')];
    await recomputeGroupMemberKeys('g1', TODAY);
    expect(state.updates).toEqual([{ id: 'g1', data: { memberKeys: ['pA', 'pB'] } }]);
  });

  it('does not write when unchanged', async () => {
    state.groups['g1'] = { tenants: ['t1'], memberKeys: ['pA'] };
    state.memberships = [member('pA', 'g1')];
    await recomputeGroupMemberKeys('g1', TODAY);
    expect(state.updates).toEqual([]);
  });

  it('removes an ex-member', async () => {
    state.groups['g1'] = { tenants: ['t1'], memberKeys: ['pA', 'pB'] };
    state.memberships = [member('pA', 'g1'), member('pB', 'g1', { dateOfExit: '20261202' })];
    await recomputeGroupMemberKeys('g1', TODAY);
    expect(state.updates).toEqual([{ id: 'g1', data: { memberKeys: ['pA'] } }]);
  });

  it('is a no-op for a missing group', async () => {
    state.memberships = [member('pA', 'g1')];
    await recomputeGroupMemberKeys('g1', TODAY);
    expect(state.updates).toEqual([]);
  });
});

describe('handleGroupMemberKeys', () => {
  const event = (before: Doc | undefined, after: Doc | undefined) => ({
    params: { membershipId: 'm1' },
    data: {
      before: { exists: before !== undefined, data: () => before },
      after: { exists: after !== undefined, data: () => after },
    },
  });

  it('recomputes both groups for a moved membership', async () => {
    state.groups['g1'] = { tenants: ['t1'], memberKeys: ['pA'] };
    state.groups['g2'] = { tenants: ['t1'], memberKeys: [] };
    state.memberships = [member('pA', 'g2')]; // already moved
    await handleGroupMemberKeys(event(member('pA', 'g1'), member('pA', 'g2')) as never);
    expect(state.updates).toEqual([
      { id: 'g1', data: { memberKeys: [] } },
      { id: 'g2', data: { memberKeys: ['pA'] } },
    ]);
  });

  it('ignores an org membership', async () => {
    state.groups['o1'] = { tenants: ['t1'] };
    await handleGroupMemberKeys(event(undefined, member('pA', 'o1', { orgModelType: 'org' })) as never);
    expect(state.updates).toEqual([]);
  });
});

describe('runGroupMemberKeysReconcile', () => {
  it('recomputes the groups with an exit in the last 7 days, once each', async () => {
    const today = getTodayStr(DateFormat.StoreDate);
    const daysAgo = (n: number) => addDuration(today, { days: -n });
    state.groups['g1'] = { tenants: ['t1'], memberKeys: ['pA', 'pB'] };
    state.groups['g2'] = { tenants: ['t1'], memberKeys: ['pC'] };
    state.groups['g3'] = { tenants: ['t1'], memberKeys: ['pD'] };
    state.memberships = [
      member('pA', 'g1', { dateOfExit: daysAgo(1) }),
      member('pB', 'g1', { dateOfExit: daysAgo(3) }), // a missed run
      member('pC', 'g2', { dateOfExit: daysAgo(7) }),
      member('pD', 'g3', { dateOfExit: daysAgo(8) }), // outside the window: left alone
    ];
    await runGroupMemberKeysReconcile();
    expect(state.updates).toEqual([
      { id: 'g1', data: { memberKeys: [] } },
      { id: 'g2', data: { memberKeys: [] } },
    ]);
  });
});

describe('handleGroupWriteMemberKeys', () => {
  const groupEvent = (before: Doc | undefined, after: Doc | undefined) => ({
    params: { groupId: 'g1' },
    data: {
      before: { exists: before !== undefined, data: () => before },
      after: { exists: after !== undefined, data: () => after },
    },
  }) as unknown as Parameters<typeof handleGroupWriteMemberKeys>[0];

  it('recomputes memberKeys when the group tenants change', async () => {
    state.groups['g1'] = { tenants: ['t2'], memberKeys: ['pA'] };
    state.memberships = [member('pA', 'g1'), member('pB', 'g1', { tenants: ['t2'] })];
    await handleGroupWriteMemberKeys(groupEvent({ tenants: ['t1'] }, { tenants: ['t2'] }));
    expect(state.updates).toEqual([{ id: 'g1', data: { memberKeys: ['pB'] } }]);
  });

  it('writes nothing after the mirror\'s own write (the recompute finds it current, no loop)', async () => {
    state.groups['g1'] = { tenants: ['t1'], memberKeys: ['pA'] };
    state.memberships = [member('pA', 'g1')];
    await handleGroupWriteMemberKeys(groupEvent({ tenants: ['t1'], memberKeys: [] }, { tenants: ['t1'], memberKeys: ['pA'] }));
    expect(state.updates).toEqual([]);
  });

  it('repairs memberKeys written back stale by an old client (final review I3)', async () => {
    // an app released before 1.195 saved a group it loaded before pB joined and pA left
    state.groups['g1'] = { tenants: ['t1'], memberKeys: ['pA'] };
    state.memberships = [member('pA', 'g1', { dateOfExit: '20261101' }), member('pB', 'g1')];
    await handleGroupWriteMemberKeys(groupEvent({ tenants: ['t1'], memberKeys: ['pB'] }, { tenants: ['t1'], memberKeys: ['pA'] }));
    expect(state.updates).toEqual([{ id: 'g1', data: { memberKeys: ['pB'] } }]);
  });

  it('does nothing when neither tenants nor memberKeys changed', async () => {
    state.groups['g1'] = { tenants: ['t1'], memberKeys: ['pX'] };
    state.memberships = [member('pA', 'g1')];
    await handleGroupWriteMemberKeys(groupEvent({ tenants: ['t1'], memberKeys: ['pX'], name: 'a' }, { tenants: ['t1'], memberKeys: ['pX'], name: 'b' }));
    expect(state.updates).toEqual([]);
  });

  it('does nothing on create or delete', async () => {
    state.groups['g1'] = { tenants: ['t1'] };
    state.memberships = [member('pA', 'g1')];
    await handleGroupWriteMemberKeys(groupEvent(undefined, { tenants: ['t1'] }));
    await handleGroupWriteMemberKeys(groupEvent({ tenants: ['t1'] }, undefined));
    expect(state.updates).toEqual([]);
  });
});
