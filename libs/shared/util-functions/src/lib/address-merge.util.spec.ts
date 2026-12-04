import { describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';

import { AddressModel } from '@okr/shared-models';

import { hasAllowedTenant, mergeDuplicateAddresses, referencedLoserKeys, restrictMergePatch, shouldMergeOnWrite } from './address-merge.util';

vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));

function addr(overrides: Partial<AddressModel> = {}): AddressModel {
  return Object.assign(new AddressModel('scs'), {
    parentKey: 'person.p1',
    addressChannel: 'email',
    email: 'a@b.ch',
    ...overrides,
  });
}

describe('shouldMergeOnWrite', () => {
  it('is true on create', () => {
    expect(shouldMergeOnWrite(undefined, addr())).toBe(true);
  });
  it('is false on delete', () => {
    expect(shouldMergeOnWrite(addr(), undefined)).toBe(false);
  });
  it('is false on a change that keeps the identity', () => {
    expect(shouldMergeOnWrite(addr(), addr({ isFavorite: true }))).toBe(false);
  });
  it('is true when the value changes', () => {
    expect(shouldMergeOnWrite(addr(), addr({ email: 'c@d.ch' }))).toBe(true);
  });
  it('is true when un-archiving', () => {
    expect(shouldMergeOnWrite(addr({ isArchived: true }), addr())).toBe(true);
  });
  it('is false when archiving', () => {
    expect(shouldMergeOnWrite(addr(), addr({ isArchived: true }))).toBe(false);
  });
  it('is false for postal', () => {
    const p = addr({ addressChannel: 'postal', streetName: 'Seestrasse', streetNumber: '1', zipCode: '8712', city: 'Stäfa' });
    expect(shouldMergeOnWrite(undefined, p)).toBe(false);
  });
  it('is false for an unparseable phone', () => {
    expect(shouldMergeOnWrite(undefined, addr({ addressChannel: 'phone', email: '', phone: 'abc' }))).toBe(false);
  });
  it('is false without a parentKey', () => {
    expect(shouldMergeOnWrite(undefined, addr({ parentKey: '' }))).toBe(false);
  });
});

describe('restrictMergePatch', () => {
  const patch = { tenants: ['x', 'y'], collectedBy: ['x', 'y'] } as Parameters<typeof restrictMergePatch>[0];

  it('drops a tenant the parent does not have', () => {
    const r = restrictMergePatch(patch, { tenants: ['y'], collectedBy: ['y'] }, ['y']);
    expect(r.tenants).toEqual(['y']);
    expect(r.collectedBy).toEqual(['y']);
  });
  it('adds an allowed tenant', () => {
    const r = restrictMergePatch(patch, { tenants: ['y'], collectedBy: ['y'] }, ['x', 'y']);
    expect(r.tenants).toEqual(['x', 'y']);
  });
  it('never removes the survivor tenants, and falls back to tenants for collectedBy', () => {
    const r = restrictMergePatch({ tenants: [], collectedBy: [] } as unknown as typeof patch, { tenants: ['y', 'z'] }, ['y']);
    expect(r.tenants).toEqual(['y', 'z']);
    expect(r.collectedBy).toEqual(['y', 'z']);
  });
});

describe('hasAllowedTenant', () => {
  it('is false when the row has no tenant of the parent (no merge)', () => {
    expect(hasAllowedTenant({ tenants: ['x'] }, ['y'])).toBe(false);
  });
  it('is false when the row also names a foreign tenant', () => {
    expect(hasAllowedTenant({ tenants: ['x', 'y'] }, ['y'])).toBe(false);
  });
  it('is false for empty tenants', () => {
    expect(hasAllowedTenant({ tenants: [] }, ['y'])).toBe(false);
  });
  it('is true when all tenants belong to the parent', () => {
    expect(hasAllowedTenant({ tenants: ['y'] }, ['y', 'z'])).toBe(true);
  });
});

describe('referencedLoserKeys', () => {
  it('returns the losers a trainer profile names, in loser order', () => {
    const profiles = [{ bankAddressKey: 'l2' }, { postalAddressKey: 'l1', bankAddressKey: 'other' }];
    expect(referencedLoserKeys(['l1', 'l2', 'l3'], profiles)).toEqual(['l1', 'l2']);
  });
  it('is empty when no profile names a loser (the survivor may be referenced)', () => {
    expect(referencedLoserKeys(['l1'], [{ bankAddressKey: 'survivor' }, {}])).toEqual([]);
  });
});

describe('mergeDuplicateAddresses', () => {
  type Row = { id: string; ms: number; data: Partial<AddressModel> };

  /** A fake Firestore: one parent doc, the parent's address rows, and trainer profiles answered by `in` queries. */
  function fakeDb(rows: Row[], profiles: Record<string, unknown>[]) {
    const updates: { id: string; data: unknown }[] = [];
    const deletes: string[] = [];
    const profileQueries: { field: string; keys: string[] }[] = [];
    const collection = (name: string) => ({
      doc: (id: string) => ({ kind: 'doc', name, id }),
      where: (field: string, _op: string, value: unknown) => ({ kind: 'query', name, field, value }),
    });
    const tx = {
      get: vi.fn(async (ref: { kind: string; name: string; field?: string; value?: unknown }) => {
        if (ref.kind === 'doc') return { exists: true, data: () => ({ tenants: ['scs', 'kring'] }) };
        if (ref.name === 'addresses') {
          return { docs: rows.map((r) => ({ id: r.id, createTime: { toMillis: () => r.ms }, data: () => r.data })) };
        }
        const keys = ref.value as string[];
        profileQueries.push({ field: ref.field ?? '', keys });
        return { docs: profiles.filter((p) => keys.includes(p[ref.field ?? ''] as string)).map((p) => ({ data: () => p })) };
      }),
      update: vi.fn((ref: { id: string }, data: unknown) => updates.push({ id: ref.id, data })),
      delete: vi.fn((ref: { id: string }) => deletes.push(ref.id)),
    };
    const db = { collection, runTransaction: async (fn: (t: typeof tx) => unknown) => fn(tx) } as unknown as Firestore;
    return { db, updates, deletes, profileQueries };
  }

  const rows: Row[] = [
    { id: 'old', ms: 1, data: { addressChannel: 'bankaccount', iban: 'CH93 0076 2011 6238 5295 7', parentKey: 'person.p1', tenants: ['scs'] } },
    { id: 'new', ms: 2, data: { addressChannel: 'bankaccount', iban: 'CH9300762011623852957', parentKey: 'person.p1', tenants: ['kring'] } },
  ];
  const identity = 'bankaccount|CH9300762011623852957';

  it('merges into the oldest row when no trainer profile references a loser', async () => {
    const { db, updates, deletes, profileQueries } = fakeDb(rows, [{ bankAddressKey: 'old' }]);
    expect(await mergeDuplicateAddresses(db, 'person.p1', identity, 'new')).toEqual({ survivorKey: 'old', deleted: ['new'] });
    expect(updates.map((u) => u.id)).toEqual(['old']);
    expect(deletes).toEqual(['new']);
    expect(profileQueries).toEqual([{ field: 'postalAddressKey', keys: ['new'] }, { field: 'bankAddressKey', keys: ['new'] }]);
  });

  it('skips the group, writing nothing, when a trainer profile references a loser', async () => {
    const { db, updates, deletes } = fakeDb(rows, [{ bankAddressKey: 'new' }]);
    expect(await mergeDuplicateAddresses(db, 'person.p1', identity, 'new')).toBeUndefined();
    expect(updates).toEqual([]);
    expect(deletes).toEqual([]);
  });
});
