import { describe, expect, it, vi } from 'vitest';
import { SUBJECT_DATA_MAP, resolveDocs } from './subject-data-map';
import { NON_PERSONAL_COLLECTIONS } from './audit/allowlist';
import { anonymizePatch } from './erasure-execute';

// Users help users (spec 1.188 §13/§14): the rows beyond the three main collections.
const REQUESTS: Record<string, { id: string; tenants: string[]; contact: boolean }[]> = {
  requesterPersonKey: [{ id: 'r1', tenants: ['uhu'], contact: true }, { id: 'r2', tenants: ['other'], contact: true }],
  helperPersonKey: [{ id: 'r3', tenants: ['TENANT-1'], contact: true }, { id: 'r1', tenants: ['uhu'], contact: true }, { id: 'r4', tenants: ['uhu'], contact: false }],
  // the subject's library entries: e2 lies in another tenant, so its ratings are not the subject's
  authorPersonKey: [{ id: 'e1', tenants: ['uhu'], contact: false }, { id: 'e2', tenants: ['other'], contact: false }],
};
// entry ratings by collection: entryKey → rating ids
const ENTRY_RATINGS: Record<string, Record<string, string[]>> = {
  'uhu-ratings': { e1: ['p1', 'p2'], e2: ['p3'] },
  'uhu-rating-queue': { e1: ['q1'] },
};

vi.mock('firebase-admin/firestore', () => {
  const requestDoc = (r: { id: string; tenants: string[]; contact: boolean }) => ({
    id: r.id,
    get: (f: string) => (f === 'tenants' ? r.tenants : undefined),
    ref: { collection: (sub: string) => ({ doc: (d: string) => ({ get: async () => ({ exists: r.contact, id: d, ref: { path: `uhu-requests/${r.id}/${sub}/${d}` } }) }) }) },
  });
  class Q {
    constructor(public name: string, public preds: unknown[][] = []) {}
    where(...a: unknown[]) { return new Q(this.name, [...this.preds, a]); }
    async get() {
      const field = this.preds[0]?.[0] as string;
      if (field === 'entryKey') {
        const keys = this.preds[0]?.[2] as string[];
        const ids = keys.flatMap((k) => ENTRY_RATINGS[this.name]?.[k] ?? []);
        return { docs: ids.map((id) => ({ id, get: () => undefined, ref: { path: `${this.name}/${id}` } })) };
      }
      return { docs: (REQUESTS[field] ?? []).map(requestDoc) };
    }
  }
  return {
    getFirestore: () => ({ collection: (n: string) => new Q(n), collectionGroup: (n: string) => new Q(n) }),
    FieldPath: { documentId: () => '__name__' },
    FieldValue: { delete: () => ({ t: 'delete' }) },
    Filter: { where: (f: string, op: string, v: unknown) => ({ t: 'where', f, op, v }), or: (...c: unknown[]) => ({ t: 'or', c }), and: (...c: unknown[]) => ({ t: 'and', c }) },
  };
});

const CTX = { uid: 'U', personKey: 'PK', parentKey: 'person.PK', tenantId: 'TENANT-1', email: 'a@b.ch' };
const row = (name: string) => SUBJECT_DATA_MAP.find((e) => e.collection === name);

describe('UHU rows', () => {
  it('deletes and exports the ratings about the helper, queue included', () => {
    for (const name of ['uhu-ratings', 'uhu-rating-queue']) {
      const e = row(name);
      expect(e, name).toBeDefined();
      expect(e?.onErasure).toBe('delete');
      expect(e?.onExport).toBe('full');
      const q = e?.find(CTX) as unknown as { preds: unknown[][] };
      expect(q.preds[0]).toEqual(['helperKey', 'in', ['PK', 'TENANT-1.PK']]);
      expect(NON_PERSONAL_COLLECTIONS.has(name), `${name} must not be exempt`).toBe(false);
    }
  });

  it('keeps uhu-rated non-personal: an empty marker under a salted hash of the request key', () => {
    expect(row('uhu-rated')).toBeUndefined();
    expect(NON_PERSONAL_COLLECTIONS.has('uhu-rated')).toBe(true);
  });

  it('deletes and exports the contact of every request the subject is in, as requester or helper', async () => {
    const e = row('uhu-requests/contact');
    expect(e).toBeDefined();
    expect(e?.onErasure).toBe('delete');
    expect(e?.onExport).toBe('full');
    const docs = await resolveDocs(e!, CTX);
    // r1 once (requester and helper), r3 (own tenant); r2 is another tenant, r4 has no contact
    expect(docs.map((d) => d.ref.path).sort()).toEqual(['uhu-requests/r1/private/contact', 'uhu-requests/r3/private/contact']);
  });

  it('exports the requests where the subject is the HELPER, and anonymizes only the helper side (final review item 10)', async () => {
    const e = row('uhu-requests/helper');
    expect(e).toBeDefined();
    expect(e?.onExport).toBe('full');
    expect(e?.onErasure).toBe('anonymize');
    expect(e?.anonymizeFields).toEqual(['helperPersonKey', 'helperName']);
    const q = e?.find(CTX) as unknown as { preds: unknown[][] };
    expect(q.preds[0]).toEqual(['helperPersonKey', '==', 'PK']);
    const docs = await resolveDocs(e!, CTX);
    expect(docs.map((d) => d.id).sort()).toEqual(['r1', 'r3', 'r4']);
    // the requester row no longer carries the helper side, so nothing is anonymized twice
    expect(row('uhu-requests')?.anonymizeArrayItems).toBeUndefined();
    expect(row('uhu-requests')?.anonymizeFields).toEqual(['requesterPersonKey', 'requesterName', 'requesterTenant', 'description']);
  });
  it('erasure archives the author\'s entries, pseudonymises authorName and exports them in full (phase B)', () => {
    const e = row('uhu-library');
    expect(e).toBeDefined();
    expect(e?.onExport).toBe('full');
    expect(e?.onErasure).toBe('anonymize');
    expect(NON_PERSONAL_COLLECTIONS.has('uhu-library')).toBe(false);
    const q = e?.find(CTX) as unknown as { preds: unknown[][] };
    expect(q.preds[0]).toEqual(['authorPersonKey', '==', 'PK']);
    const data: Record<string, unknown> = { tenants: ['uhu'], authorPersonKey: 'PK', authorName: 'Anna A.', title: 'Serie anlegen', state: 'published', isArchived: false };
    const doc = { id: 'e1', get: (f: string) => data[f], data: () => data } as never;
    const patch = anonymizePatch(e!, doc, CTX, 'Gelöschtes Mitglied #ab12cd34', '20261215120000');
    expect(patch).toMatchObject({ authorPersonKey: '', authorName: 'Gelöschtes Mitglied #ab12cd34', isArchived: true });
    expect(patch).not.toHaveProperty('title');
  });
  it('exports the ratings of the author\'s own entries, published and queued, and keeps them on erasure', async () => {
    const e = row('uhu-library/ratings');
    expect(e).toBeDefined();
    expect(e?.onExport).toBe('full');
    expect(e?.onErasure).toBe('retain');
    const docs = await resolveDocs(e!, CTX);
    // e2 is another tenant's entry: its rating p3 stays out
    expect(docs.map((d) => d.ref.path).sort()).toEqual(['uhu-rating-queue/q1', 'uhu-ratings/p1', 'uhu-ratings/p2']);
  });
  it('erasure clears videoDocumentKey and archives', () => {
    const e = row('uhu-library');
    const data: Record<string, unknown> = { tenants: ['uhu'], authorPersonKey: 'PK', authorName: 'Anna A.', state: 'published', isArchived: false, videoDocumentKey: 'uhu/library/e1/0f8fad5b-d9cb-469f-a165-70867728950e.mp4' };
    const doc = { id: 'e1', get: (f: string) => data[f], data: () => data } as never;
    const patch = anonymizePatch(e!, doc, CTX, 'Gelöschtes Mitglied #ab12cd34', '20261215120000');
    expect(patch).toMatchObject({ isArchived: true, videoDocumentKey: '' });
  });
});

describe('uhu-follows', () => {
  it('is exported and deleted, found by the person key as document id', () => {
    const e = row('uhu-follows');
    expect(e).toBeDefined();
    expect(e?.onExport).toBe('full');
    expect(e?.onErasure).toBe('delete');
    expect(e?.onTenantExit).toBe('retain');
    const q = e?.find(CTX) as unknown as { preds: unknown[][] };
    expect(q.preds[0]).toEqual(['__name__', '==', 'PK']);
    expect(NON_PERSONAL_COLLECTIONS.has('uhu-follows')).toBe(false);
  });
});
