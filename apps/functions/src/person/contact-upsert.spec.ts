import { describe, expect, it, vi } from 'vitest';
import type { MergeRow } from '@okr/shared-util-core';

import { decideContactUpsert, joinContactPatch, upsertTenantContact } from './contact-upsert';

const row = (okey: string, createTimeMs: number, address: MergeRow['address']): MergeRow => ({ okey, createTimeMs, address });

const PARENT = ['scs', 'la21staefa'];

describe('decideContactUpsert', () => {
  const scsEmail = row('a1', 1, { addressChannel: 'email', email: 'x@y.ch', isFavorite: true, tenants: ['scs'] });

  it('joins an equal email of another tenant (case-insensitive)', () => {
    expect(decideContactUpsert([scsEmail], 'email', 'X@y.ch', 'la21staefa', PARENT)).toEqual({ kind: 'join', okey: 'a1' });
  });
  it('creates when the email differs', () => {
    expect(decideContactUpsert([scsEmail], 'email', 'other@y.ch', 'la21staefa', PARENT)).toEqual({ kind: 'create' });
  });
  it('ignores archived rows', () => {
    const archived = row('a1', 1, { ...scsEmail.address, isArchived: true });
    expect(decideContactUpsert([archived], 'email', 'x@y.ch', 'la21staefa', PARENT)).toEqual({ kind: 'create' });
  });
  it('is none when the row already carries the caller', () => {
    const mine = row('a1', 1, { ...scsEmail.address, tenants: ['scs', 'la21staefa'] });
    expect(decideContactUpsert([mine], 'email', 'x@y.ch', 'la21staefa', PARENT)).toEqual({ kind: 'none' });
  });
  it('prefers a row already carrying the caller over an older one', () => {
    const mine = row('b2', 5, { ...scsEmail.address, tenants: ['la21staefa'] });
    expect(decideContactUpsert([scsEmail, mine], 'email', 'x@y.ch', 'la21staefa', PARENT)).toEqual({ kind: 'none' });
  });
  it('joins the oldest of several matches', () => {
    const newer = row('a0', 9, { ...scsEmail.address });
    expect(decideContactUpsert([newer, scsEmail], 'email', 'x@y.ch', 'la21staefa', PARENT)).toEqual({ kind: 'join', okey: 'a1' });
  });
  it('creates a dob row when another tenant holds a different date', () => {
    const dob = row('d1', 1, { addressChannel: 'dob', dob: '19800101', tenants: ['scs'] });
    expect(decideContactUpsert([dob], 'dob', '19800202', 'la21staefa', PARENT)).toEqual({ kind: 'create' });
  });
  it('writes nothing for an empty value', () => {
    expect(decideContactUpsert([scsEmail], 'email', '', 'la21staefa', PARENT)).toEqual({ kind: 'none' });
  });
  it('ignores rows of another channel', () => {
    const phone = row('p1', 1, { addressChannel: 'phone', phone: '+41791234567', tenants: ['scs'] });
    expect(decideContactUpsert([phone], 'email', 'x@y.ch', 'la21staefa', PARENT)).toEqual({ kind: 'create' });
  });
});

describe('decideContactUpsert parent guard (M1)', () => {
  it('does not join a row that names a tenant the person does not have', () => {
    const foreign = row('f1', 1, { addressChannel: 'email', email: 'x@y.ch', tenants: ['elab'] });
    expect(decideContactUpsert([foreign], 'email', 'x@y.ch', 'la21staefa', PARENT)).toEqual({ kind: 'create' });
  });
  it('joins the oldest allowed row, skipping an older foreign one', () => {
    const foreign = row('f1', 1, { addressChannel: 'email', email: 'x@y.ch', tenants: ['scs', 'elab'] });
    const allowed = row('a2', 2, { addressChannel: 'email', email: 'x@y.ch', tenants: ['scs'] });
    expect(decideContactUpsert([foreign, allowed], 'email', 'x@y.ch', 'la21staefa', PARENT)).toEqual({ kind: 'join', okey: 'a2' });
  });
});

describe('joinContactPatch', () => {
  it('keeps the provenance of a legacy row without collectedBy (I1)', () => {
    expect(joinContactPatch({ tenants: ['scs'] }, 'la21staefa')).toEqual({ tenants: ['la21staefa', 'scs'], collectedBy: ['la21staefa', 'scs'] });
  });
  it('adds the caller to an existing collectedBy only', () => {
    expect(joinContactPatch({ tenants: ['scs', 'kring'], collectedBy: ['scs'] }, 'la21staefa'))
      .toEqual({ tenants: ['kring', 'la21staefa', 'scs'], collectedBy: ['la21staefa', 'scs'] });
  });
});

describe('upsertTenantContact', () => {
  type Doc = { id: string; ms: number; data: Record<string, unknown> };

  function fakeDb(docs: Doc[]) {
    const updates: { id: string; data: unknown }[] = [];
    const creates: { id: string; data: Record<string, unknown> }[] = [];
    const filters: [string, unknown][] = [];
    const query = {
      where: (field: string, _op: string, value: unknown) => { filters.push([field, value]); return query; },
    };
    const addresses = { ...query, doc: (id?: string) => ({ id: id ?? 'new-id' }) };
    const tx = {
      get: vi.fn(async () => ({
        docs: docs.map((d) => ({ id: d.id, createTime: { toMillis: () => d.ms }, data: () => d.data })),
      })),
      update: vi.fn((ref: { id: string }, data: unknown) => updates.push({ id: ref.id, data })),
      create: vi.fn((ref: { id: string }, data: Record<string, unknown>) => creates.push({ id: ref.id, data })),
    };
    const db = {
      collection: (name: string) => { expect(name).toBe('addresses'); return addresses; },
      runTransaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
    } as unknown as FirebaseFirestore.Firestore;
    return { db, updates, creates, filters };
  }

  it('joins a legacy row without wiping its provenance', async () => {
    const { db, updates, creates, filters } = fakeDb([{ id: 'a1', ms: 1, data: { addressChannel: 'email', email: 'x@y.ch', tenants: ['scs'] } }]);
    await upsertTenantContact(db, 'p1', 'email', 'X@y.ch', 'la21staefa', PARENT);
    expect(filters).toEqual([['parentKey', 'person.p1'], ['addressChannel', 'email']]);
    expect(updates).toEqual([{ id: 'a1', data: { tenants: ['la21staefa', 'scs'], collectedBy: ['la21staefa', 'scs'] } }]);
    expect(creates).toEqual([]);
  });

  it('creates a row scoped to the caller when no allowed row matches', async () => {
    const { db, updates, creates } = fakeDb([{ id: 'f1', ms: 1, data: { addressChannel: 'email', email: 'x@y.ch', tenants: ['elab'] } }]);
    await upsertTenantContact(db, 'p1', 'email', 'x@y.ch', 'la21staefa', PARENT);
    expect(updates).toEqual([]);
    expect(creates).toEqual([{ id: 'new-id', data: {
      addressChannel: 'email', email: 'x@y.ch', parentKey: 'person.p1', isFavorite: true, isArchived: false,
      tenants: ['la21staefa'], collectedBy: ['la21staefa'], index: '',
    } }]);
  });

  it('writes nothing when the caller already carries the value', async () => {
    const { db, updates, creates } = fakeDb([{ id: 'a1', ms: 1, data: { addressChannel: 'dob', dob: '19800101', tenants: ['la21staefa'] } }]);
    await upsertTenantContact(db, 'p1', 'dob', '19800101', 'la21staefa', PARENT);
    expect(updates).toEqual([]);
    expect(creates).toEqual([]);
  });
});
