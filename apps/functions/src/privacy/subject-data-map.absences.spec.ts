import { describe, expect, it, vi } from 'vitest';
import { resolveDocs, SUBJECT_DATA_MAP } from './subject-data-map';
import type { SubjectCtx } from './types';

/** Spec 1.254 — an absence belongs to the person who is away, whoever entered it. */

interface Doc { id: string; data: Record<string, unknown> }

const { DATA, QUERIES } = vi.hoisted(() => ({
  DATA: {
    absences: [
      { id: 'A-OWN', data: { personKey: 'PK-1', createdByKey: 'PK-1', isArchived: false, tenants: ['TENANT-1'] } },
      { id: 'A-ENTERED-FOR', data: { personKey: 'PK-1', createdByKey: 'PK-9', isArchived: false, tenants: ['TENANT-1'] } },
      { id: 'A-ARCHIVED', data: { personKey: 'PK-1', createdByKey: 'PK-1', isArchived: true, tenants: ['TENANT-1'] } },
      { id: 'A-OTHER', data: { personKey: 'PK-2', createdByKey: 'PK-1', isArchived: false, tenants: ['TENANT-1'] } },
      { id: 'A-FOREIGN', data: { personKey: 'PK-1', createdByKey: 'PK-1', isArchived: false, tenants: ['TENANT-2'] } },
    ],
  } as Record<string, Doc[]>,
  QUERIES: [] as [string, string, string, unknown][],
}));

vi.mock('firebase-admin/firestore', () => {
  type Pred = { f: string; op: string; v: unknown };
  class FakeQuery {
    private readonly preds: Pred[] = [];
    constructor(private readonly root: string) {}
    where(f: string, op: string, v: unknown) { this.preds.push({ f, op, v }); QUERIES.push([this.root, f, op, v]); return this; }
    async get() {
      const docs = (DATA[this.root] ?? []).filter((d) => this.preds.every((p) => d.data[p.f] === p.v));
      return { docs: docs.map((d) => ({ id: d.id, get: (f: string) => d.data[f], data: () => d.data })) };
    }
  }
  return {
    getFirestore: () => ({ collection: (n: string) => new FakeQuery(n) }),
    FieldPath: { documentId: () => '__name__' },
    Filter: { where: () => ({}), or: () => ({}), and: () => ({}) },
  };
});

const CTX: SubjectCtx = { uid: 'UID-1', personKey: 'PK-1', parentKey: 'person.PK-1', tenantId: 'TENANT-1', email: 'a@b.ch' };

const row = () => {
  const e = SUBJECT_DATA_MAP.find((x) => x.collection === 'absences');
  if (!e) throw new Error('no absences row');
  return e;
};

describe('absences — Abwesenheiten of a data subject (spec 1.254)', () => {
  it('finds the absences of the subject in the tenant, archived ones too, whoever entered them', async () => {
    const docs = await resolveDocs(row(), CTX);
    expect(docs.map((d) => d.id).sort()).toEqual(['A-ARCHIVED', 'A-ENTERED-FOR', 'A-OWN']);
  });

  it('queries by personKey only, without an isArchived filter', () => {
    QUERIES.length = 0;
    row().find(CTX);
    expect(QUERIES).toEqual([['absences', 'personKey', '==', 'PK-1']]);
  });

  it('exports in full and deletes on erasure and tenant exit', () => {
    expect(row()).toMatchObject({ dataClass: 'membership', tier: 'T2', onTenantExit: 'delete', onExport: 'full', onErasure: 'delete', tenantScope: 'tenantsArray' });
  });
});
