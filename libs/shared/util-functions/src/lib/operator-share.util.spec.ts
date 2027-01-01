import { describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';

import {
  isLeftoverOperatorRow, lacksOperatorTenant, OPERATOR_RESTORE_WINDOW_MS, operatorAddressPatch, relationParties,
  shareSubjectWithOperator, shouldShareSubject,
} from './operator-share.util';

describe('lacksOperatorTenant', () => {
  it.each([
    [['scs'], true], [['okr', 'scs'], true], [['scs', 'bka'], false], [['bka'], false],
    [['okr'], false], [['system'], false], [[], false], [undefined, false],
  ])('%j -> %s', (tenants, expected) => expect(lacksOperatorTenant(tenants as string[])).toBe(expected));
});

describe('shouldShareSubject', () => {
  const scs = { tenants: ['scs'] };
  const shared = { tenants: ['scs', 'bka'] };
  it('shares a new record', () => expect(shouldShareSubject(undefined, scs, 0)).toBe(true));
  it('ignores a new demo record and a deletion', () => {
    expect(shouldShareSubject(undefined, { tenants: ['okr'] }, 0)).toBe(false);
    expect(shouldShareSubject(scs, undefined, 0)).toBe(false);
  });
  it('leaves older records without the operator alone', () => expect(shouldShareSubject(scs, scs, 0)).toBe(false));
  it('restores a tenant a stale write dropped, but only on a fresh record', () => {
    expect(shouldShareSubject(shared, scs, 1000)).toBe(true);
    expect(shouldShareSubject(shared, scs, OPERATOR_RESTORE_WINDOW_MS)).toBe(false);
  });
});

describe('operatorAddressPatch', () => {
  const parent = ['scs', 'bka'];
  it('shares the row and keeps the provenance', () => {
    expect(operatorAddressPatch({ addressChannel: 'email', tenants: ['scs'], collectedBy: ['scs'] }, parent)).not.toHaveProperty('collectedBy');
    expect(operatorAddressPatch({ addressChannel: 'email', tenants: ['scs'] }, parent)?.['collectedBy']).toEqual(['scs']);
  });
  it('skips postal rows, unshared parents and rows of a tenant foreign to the parent', () => {
    expect(operatorAddressPatch({ addressChannel: 'postal', tenants: ['scs'] }, parent)).toBeUndefined();
    expect(operatorAddressPatch({ addressChannel: 'email', tenants: ['scs'] }, ['scs'])).toBeUndefined();
    expect(operatorAddressPatch({ addressChannel: 'email', tenants: ['bkg'] }, parent)).toBeUndefined();
  });
});

describe('isLeftoverOperatorRow', () => {
  const before = { addressChannel: 'email' as const, tenants: ['scs', 'bka'], collectedBy: ['scs'] };
  it('is true once the club left a row it had entered', () => expect(isLeftoverOperatorRow(before, { ...before, tenants: ['bka'] })).toBe(true));
  it('keeps rows the operator entered, legacy rows and rows of another club', () => {
    expect(isLeftoverOperatorRow(before, { ...before, tenants: ['bka'], collectedBy: ['scs', 'bka'] })).toBe(false);
    expect(isLeftoverOperatorRow(before, { ...before, tenants: ['bka'], collectedBy: undefined })).toBe(false);
    expect(isLeftoverOperatorRow(before, { ...before, tenants: ['bkg', 'bka'] })).toBe(false);
  });
});

describe('relationParties', () => {
  it('resolves both sides', () => {
    expect(relationParties('personalRel', { subjectKey: 'a', objectKey: 'b' })).toEqual(['persons/a', 'persons/b']);
    expect(relationParties('workrel', { subjectKey: 'a', subjectModelType: 'org', objectKey: 'b' })).toEqual(['orgs/a', 'orgs/b']);
    expect(relationParties('workrel', { subjectKey: 'a', objectKey: '' })).toBeUndefined();
  });
});

describe('shareSubjectWithOperator', () => {
  /** Minimal in-memory Firestore: arrayUnion is applied to `tenants` whatever its sentinel looks like. */
  function fakeDb(store: Record<string, Record<string, unknown>>): Firestore {
    const ref = (path: string) => ({
      get: async () => snap(path),
      update: vi.fn(async (patch: Record<string, unknown>) => {
        store[path] = { ...store[path], ...patch, tenants: [...(store[path]['tenants'] as string[]), 'bka'] };
      }),
    });
    const snap = (path: string) => ({ id: path.split('/')[1], exists: !!store[path], data: () => store[path], ref: ref(path) });
    return {
      doc: ref,
      getAll: async (...refs: { get: () => Promise<unknown> }[]) => Promise.all(refs.map((r) => r.get())),
      collection: (name: string) => ({
        doc: (id: string) => ref(`${name}/${id}`),
        where: (field: string, _op: string, value: unknown) => ({
          get: async () => ({ docs: Object.keys(store).filter((p) => p.startsWith(`${name}/`) && store[p][field] === value).map(snap) }),
        }),
      }),
    } as unknown as Firestore;
  }

  it('shares the person, its addresses and the relations whose other side is shared', async () => {
    const store: Record<string, Record<string, unknown>> = {
      'persons/p1': { tenants: ['scs'] },
      'persons/p2': { tenants: ['scs', 'bka'] },
      'persons/p3': { tenants: ['scs'] },
      'addresses/a1': { tenants: ['scs'], parentKey: 'person.p1', addressChannel: 'email' },
      'personal-rels/r1': { tenants: ['scs'], subjectKey: 'p1', objectKey: 'p2' },
      'personal-rels/r2': { tenants: ['scs'], subjectKey: 'p3', objectKey: 'p1' },
    };
    await shareSubjectWithOperator(fakeDb(store), 'person', 'p1');
    expect(store['persons/p1']['tenants']).toEqual(['scs', 'bka']);
    expect(store['addresses/a1']['tenants']).toEqual(['scs', 'bka']);
    expect(store['personal-rels/r1']['tenants']).toEqual(['scs', 'bka']);
    expect(store['personal-rels/r2']['tenants']).toEqual(['scs']);
  });
});
