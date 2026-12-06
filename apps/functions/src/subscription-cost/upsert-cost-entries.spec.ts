import { beforeEach, describe, expect, it, vi } from 'vitest';
import { upsertCostEntries } from './upsert-cost-entries';

type Doc = Record<string, unknown>;
const store = new Map<string, Map<string, Doc>>();
let commits: number[] = [];

const coll = (name: string) => {
  if (!store.has(name)) store.set(name, new Map());
  return store.get(name) as Map<string, Doc>;
};

/** Minimal in-memory Firestore: equality / `in` filters, batch set + delete. */
function fakeDb() {
  const query = (name: string, filters: { f: string; op: string; v: unknown }[]) => ({
    where(f: string, op: string, v: unknown) { return query(name, [...filters, { f, op, v }]); },
    async get() {
      const docs = [...coll(name).entries()]
        .filter(([, d]) => filters.every(({ f, op, v }) => (op === 'in' ? (v as unknown[]).includes(d[f]) : d[f] === v)))
        .map(([id, d]) => ({ id, data: () => d }));
      return { docs };
    },
  });
  return {
    collection: (name: string) => ({ ...query(name, []), doc: (id: string) => ({ name, id }) }),
    batch: () => {
      const ops: (() => void)[] = [];
      return {
        set: (ref: { name: string; id: string }, data: Doc) => { ops.push(() => coll(ref.name).set(ref.id, data)); },
        delete: (ref: { name: string; id: string }) => { ops.push(() => coll(ref.name).delete(ref.id)); },
        commit: async () => { commits.push(ops.length); ops.forEach(o => o()); },
      };
    },
  } as never;
}

const seedRate = (id: string, from: string, date: string, rate: number) =>
  coll('exchange-rates').set(id, { fromCurrency: from, toCurrency: 'CHF', date, rate, isArchived: false, tenants: ['scs'] });

const input = (over: Record<string, unknown> = {}) => ({
  contractKey: 'C1', tenantId: 'bkg', source: 'api' as const, months: ['202611'],
  rows: [
    { month: '202611', item: 'Cloud Firestore', amountCents: 1000, currency: 'CHF' },
    { month: '202611', item: 'Cloud Functions', amountCents: 500, currency: 'CHF' },
  ],
  importRef: 'gcp-export:2026-12-06', ...over,
});

describe('upsertCostEntries', () => {
  beforeEach(() => { store.clear(); commits = []; });

  it('writes one entry per row with deterministic ids', async () => {
    const res = await upsertCostEntries(fakeDb(), input());
    expect(res).toEqual({ written: 2, deleted: 0 });
    expect([...coll('cost-entries').keys()].sort()).toEqual(['C1_202611_api_cloud-firestore', 'C1_202611_api_cloud-functions']);
    const e = coll('cost-entries').get('C1_202611_api_cloud-firestore') as Doc;
    expect(e).toMatchObject({ contractKey: 'C1', month: '202611', source: 'api', tenants: ['bkg'], amountChf: 1000, fxRate: 1, importRef: 'gcp-export:2026-12-06' });
    expect(e['okey']).toBeUndefined();
    expect(e['updatedAt']).toMatch(/^\d{14}$/);
  });

  it('a second run with the same rows writes the same ids', async () => {
    await upsertCostEntries(fakeDb(), input());
    const first = [...coll('cost-entries').keys()].sort();
    const res = await upsertCostEntries(fakeDb(), input());
    expect([...coll('cost-entries').keys()].sort()).toEqual(first);
    expect(res).toEqual({ written: 2, deleted: 0 });
  });

  it('deletes api entries of a re-synced month that are no longer returned', async () => {
    await upsertCostEntries(fakeDb(), input());
    const res = await upsertCostEntries(fakeDb(), input({ rows: [{ month: '202611', item: 'Cloud Firestore', amountCents: 900, currency: 'CHF' }] }));
    expect(res).toEqual({ written: 1, deleted: 1 });
    expect([...coll('cost-entries').keys()]).toEqual(['C1_202611_api_cloud-firestore']);
  });

  it('skips a month that has a bill entry', async () => {
    coll('cost-entries').set('C1_202611_bill_all', { contractKey: 'C1', month: '202611', source: 'bill', tenants: ['bkg'] });
    const res = await upsertCostEntries(fakeDb(), input());
    expect(res).toEqual({ written: 0, deleted: 0 });
    expect(coll('cost-entries').size).toBe(1);
  });

  it('an archived bill entry does not block the month', async () => {
    coll('cost-entries').set('C1_202611_bill_all', { contractKey: 'C1', month: '202611', source: 'bill', isArchived: true, tenants: ['bkg'] });
    const res = await upsertCostEntries(fakeDb(), input());
    expect(res).toEqual({ written: 2, deleted: 0 });
  });

  it('converts USD with the month-end rate and stores fxRate', async () => {
    seedRate('r1', 'USD', '20261130', 0.9);
    seedRate('r2', 'USD', '20261015', 0.8);
    await upsertCostEntries(fakeDb(), input({ rows: [{ month: '202611', item: 'Cloud Firestore', amountCents: 1000, currency: 'USD' }] }));
    expect(coll('cost-entries').get('C1_202611_api_cloud-firestore')).toMatchObject({ amountChf: 900, fxRate: 0.9, amount: { amount: 1000, currency: 'USD' } });
  });

  it('falls back to the latest earlier rate when month end has none', async () => {
    seedRate('r1', 'USD', '20261127', 0.9);
    seedRate('r2', 'USD', '20261202', 0.5);
    await upsertCostEntries(fakeDb(), input({ rows: [{ month: '202611', item: 'Cloud Firestore', amountCents: 1000, currency: 'USD' }] }));
    expect(coll('cost-entries').get('C1_202611_api_cloud-firestore')).toMatchObject({ amountChf: 900, fxRate: 0.9 });
  });

  it('leaves a month untouched when no rate exists', async () => {
    coll('cost-entries').set('C1_202611_api_old', { contractKey: 'C1', month: '202611', source: 'api', tenants: ['bkg'] });
    const res = await upsertCostEntries(fakeDb(), input({ rows: [{ month: '202611', item: 'X', amountCents: 1000, currency: 'USD' }] }));
    expect(res).toEqual({ written: 0, deleted: 0 });
    expect([...coll('cost-entries').keys()]).toEqual(['C1_202611_api_old']);
  });

  it('commits in batches of at most 400', async () => {
    const rows = Array.from({ length: 450 }, (_, i) => ({ month: '202611', item: `item ${i}`, amountCents: 1, currency: 'CHF' }));
    await upsertCostEntries(fakeDb(), input({ rows }));
    expect(commits).toEqual([400, 50]);
  });
});
