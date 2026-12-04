import { describe, expect, it, vi } from 'vitest';
import { resolveArrayItemDocs, resolveDocs, SUBJECT_DATA_MAP } from './subject-data-map';
import { arrayItemsPatch } from './erasure-execute';
import { buildPreview, firestoreArrayItemFetcher } from './erasure-preview';
import type { SubjectCtx } from './types';

/**
 * Spec 1.192 F1 — a prospect is identified by e-mail alone, and its traces outside `addresses` are:
 *  - `emailEvents`: the Mailtrap events, one row per event, the recipient in `email` (no tenant field);
 *  - `activities`: address activities (payload `prospect.<okey>: <channel>`) and agent activities
 *    (payload = the bare prospect okey), neither of which has the subject as author;
 *  - `mailings.deliveries[]`: the row of the prospect keeps `personKey 'prospect.<okey>'`.
 */
interface Doc { id: string; data: Record<string, unknown> }

const DATA: Record<string, Doc[]> = {
  addresses: [
    { id: 'A2', data: { parentKey: 'prospect.P1', addressChannel: 'email', email: 'a@b.ch', tenants: ['TENANT-1'] } },
    { id: 'A5', data: { parentKey: 'person.PK-1', addressChannel: 'email', email: 'A@B.ch', tenants: ['TENANT-1'] } },
    // the same e-mail as a prospect of ANOTHER tenant: must not be linked from TENANT-1
    { id: 'A6', data: { parentKey: 'prospect.P50', addressChannel: 'email', email: 'a@b.ch', tenants: ['TENANT-2'] } },
    { id: 'A4', data: { parentKey: 'prospect.P9', addressChannel: 'email', email: 'other@b.ch', tenants: ['TENANT-1'] } },
  ],
  emailEvents: [
    { id: 'E1', data: { event: 'open', email: 'a@b.ch' } },
    { id: 'E2', data: { event: 'open', email: 'other@b.ch' } },
    { id: 'E3', data: { event: 'delivery', email: 'A@B.ch' } },
  ],
  activities: [
    { id: 'X1', data: { tenants: ['TENANT-1'], scope: 'address', payload: 'prospect.P1: email', author: { key: 'ADMIN' } } },
    { id: 'X2', data: { tenants: ['TENANT-1'], scope: 'marketing-agent', payload: 'P1', author: { key: 'ADMIN' } } },
    { id: 'X3', data: { tenants: ['TENANT-1'], scope: 'address', payload: 'prospect.P9: email', author: { key: 'ADMIN' } } },
    { id: 'X4', data: { tenants: ['TENANT-1'], scope: 'address', payload: 'prospect.P11: email', author: { key: 'ADMIN' } } },
    { id: 'X5', data: { tenants: ['TENANT-1'], scope: 'address', payload: 'A9: email/x', author: { key: 'PK-1' } } },
    { id: 'X7', data: { tenants: ['TENANT-1'], scope: 'address', payload: 'prospect.P50: email', author: { key: 'ADMIN' } } },
    { id: 'X6', data: { tenants: ['TENANT-2'], scope: 'address', payload: 'prospect.P1: email', author: { key: 'ADMIN' } } },
    // phase-1 / old-client format (final review I1): `<addressOkey>: <channel>/<value>` — the e-mail in clear
    { id: 'X8', data: { tenants: ['TENANT-1'], scope: 'address', payload: 'A2: email/a@b.ch', author: { key: 'ADMIN' } } },
    { id: 'X9', data: { tenants: ['TENANT-1'], scope: 'address', payload: 'A4: email/other@b.ch', author: { key: 'ADMIN' } } },
    { id: 'X10', data: { tenants: ['TENANT-1'], scope: 'address', payload: 'A3: email = xa@b.ch', author: { key: 'ADMIN' } } },
    // the address doc is already gone, so no prospect key leads here — only the e-mail does
    { id: 'X11', data: { tenants: ['TENANT-1'], scope: 'address', payload: 'A88: email/gone@b.ch', author: { key: 'ADMIN' } } },
    { id: 'X12', data: { tenants: ['TENANT-2'], scope: 'address', payload: 'A88: email/gone@b.ch', author: { key: 'ADMIN' } } },
  ],
  mailings: [
    { id: 'M1', data: { tenants: ['TENANT-1'], deliveries: [{ personKey: 'prospect.P1', channels: ['email'], email: '' }, { personKey: 'PK-7', channels: ['email'] }] } },
    { id: 'M2', data: { tenants: ['TENANT-1'], deliveries: [{ personKey: 'PK-7', channels: ['email'] }] } },
  ],
};

vi.mock('firebase-admin/firestore', () => {
  type Pred = { f?: string; op?: string; v?: unknown; or?: Pred[]; and?: Pred[] };
  const holds = (doc: Doc, p: Pred): boolean => {
    if (p.or) return p.or.some((q) => holds(doc, q));
    if (p.and) return p.and.every((q) => holds(doc, q));
    const value = p.f === '__name__' ? doc.id : p.f!.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], doc.data);
    if (p.op === 'in') return (p.v as unknown[]).includes(value);
    if (p.op === 'array-contains') return Array.isArray(value) && value.includes(p.v);
    return value === p.v;
  };
  class FakeQuery {
    private readonly preds: Pred[] = [];
    constructor(private readonly root: string) {}
    where(f: string | Pred, op?: string, v?: unknown) { this.preds.push(typeof f === 'string' ? { f, op, v } : f); return this; }
    async get() {
      const docs = (DATA[this.root] ?? []).filter((d) => this.preds.every((p) => holds(d, p)));
      return { docs: docs.map((d) => ({ id: d.id, get: (f: string) => f.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], d.data) })) };
    }
  }
  return {
    getFirestore: () => ({ collection: (n: string) => new FakeQuery(n) }),
    FieldPath: { documentId: () => '__name__' },
    Filter: {
      where: (f: string, op: string, v: unknown) => ({ f, op, v }),
      or: (...a: Pred[]) => ({ or: a }),
      and: (...a: Pred[]) => ({ and: a }),
    },
  };
});

const CTX: SubjectCtx = { uid: 'UID-1', personKey: 'PK-1', parentKey: 'person.PK-1', tenantId: 'TENANT-1', email: 'a@b.ch' };
const row = (c: string) => {
  const e = SUBJECT_DATA_MAP.find((r) => r.collection === c);
  if (!e) throw new Error(`no row for ${c}`);
  return e;
};
const ids = (docs: { id: string }[]) => docs.map((d) => d.id).sort();

describe('emailEvents (F1)', () => {
  it('does not link a prospect of another tenant with the same e-mail', async () => {
    const keys = await row('mailings').anonymizeArrayItems!.extraKeys!(CTX);
    expect(keys).not.toContain('prospect.P50');
  });
  it('finds the events addressed to the subject e-mail, never another recipient', async () => {
    expect(ids(await resolveDocs(row('emailEvents'), CTX))).toEqual(['E1', 'E3']);   // E3: stored as 'A@B.ch'
  });
  it('is exported in full and deleted on erasure', () => {
    expect(row('emailEvents')).toMatchObject({ dataClass: 'contact', onExport: 'full', onErasure: 'delete' });
  });
  it('finds nothing for a subject without an e-mail', async () => {
    expect(await resolveDocs(row('emailEvents'), { ...CTX, email: '' })).toEqual([]);
  });
});

describe('activities — prospect traces (F1)', () => {
  it('finds the address and agent activities of the subject prospect, not of another lead or tenant', async () => {
    const found = ids(await resolveDocs(row('activities'), CTX));
    expect(found).toContain('X1');
    expect(found).toContain('X2');
    expect(found).not.toContain('X3');
    expect(found).not.toContain('X4');
    expect(found).not.toContain('X6');
    expect(found).not.toContain('X7');   // P50 is another tenant's prospect with the same e-mail
  });
  it('keeps the activities the subject authored', async () => {
    expect(ids(await resolveDocs(row('activities'), CTX))).toContain('X5');
  });
  it('finds the legacy address log rows that hold the subject e-mail in clear (final review I1)', async () => {
    const found = ids(await resolveDocs(row('activities'), CTX));
    expect(found).toContain('X8');
    expect(found).not.toContain('X9');    // another lead
    expect(found).not.toContain('X10');   // xa@b.ch is not a@b.ch: anchored, never a substring test
  });
  it('finds a legacy row even when the prospect address is already gone, in the own tenant only', async () => {
    expect(ids(await resolveDocs(row('activities'), { ...CTX, personKey: '', email: 'gone@b.ch' }))).toEqual(['X11']);
  });
  it('adds nothing for an e-mail without a prospect record', async () => {
    expect(ids(await resolveDocs(row('activities'), { ...CTX, email: 'nobody@b.ch' }))).toEqual(['X5']);
  });
});

describe('favourite e-mail of a Benutzername account (security review)', () => {
  // The member edits this address themselves: it must not reach records that hold nothing but an e-mail.
  const FAV: SubjectCtx = { ...CTX, emailFromFavourite: true };
  it('reaches no delivery events', async () => {
    expect(await resolveDocs(row('emailEvents'), FAV)).toEqual([]);
  });
  it('links no prospect and no legacy address log row, keeps own activities', async () => {
    expect(ids(await resolveDocs(row('activities'), FAV))).toEqual(['X5']);
  });
  it('adds no prospect delivery keys to the mailings anonymisation', async () => {
    expect(await row('mailings').anonymizeArrayItems!.extraKeys!(FAV)).toEqual([]);
  });
  it('reaches no prospect address or prospect record', async () => {
    const addrIds = ids(await resolveDocs(row('addresses'), FAV));
    const prospectIds = ids(await resolveDocs(row('prospects'), FAV));
    expect(prospectIds).toEqual([]);
    expect(addrIds).toContain('A5');      // the own vault stays reachable
    expect(addrIds).not.toContain('A2');  // the prospect P1's address does not
  });
});

describe('mailings deliveries — prospect rows (F1)', () => {
  const mailings = row('mailings');
  it('reaches the mailings of the tenant', async () => {
    // only the mailings that hold the subject (M2 has no element of theirs)
    expect(ids(await resolveArrayItemDocs(mailings, CTX))).toEqual(['M1']);
  });
  it('reaches none for a subject that is in no mailing', async () => {
    expect(await resolveArrayItemDocs(mailings, { ...CTX, personKey: 'PK-99', email: 'nobody@b.ch' })).toEqual([]);
  });
  it('the erasure preview reports 0 mailings for such a subject', async () => {
    const p = await buildPreview({ ...CTX, personKey: 'PK-99', email: 'nobody@b.ch' }, [mailings], async () => [], 2, [], firestoreArrayItemFetcher);
    expect(p.willAnonymize).toEqual([]);
  });
  it('the preview counts the one mailing that holds the prospect', async () => {
    const p = await buildPreview(CTX, [mailings], async () => [], 2, [], firestoreArrayItemFetcher);
    expect(p.willAnonymize.map((r) => [r.collection, r.count])).toEqual([['mailings', 1]]);
  });
  it('anonymises the row of the subject prospect and no other element', async () => {
    const keys = await mailings.anonymizeArrayItems!.extraKeys!(CTX);
    expect(keys).toEqual(['prospect.P1']);
    const [m1] = await resolveArrayItemDocs(mailings, CTX);
    const patch = arrayItemsPatch(mailings, m1, CTX, keys);
    expect(patch).toBeUndefined();   // the email field is already '' and nothing else is cleared
  });
  it('clears a still-filled name and keeps the keys', async () => {
    const doc = { id: 'M', get: (f: string) => ({ deliveries: [{ personKey: 'prospect.P1', channels: ['email'], name: 'Hans' }, { personKey: 'PK-7', name: 'Eva' }] } as Record<string, unknown>)[f] };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const patch = arrayItemsPatch(mailings, doc as any, CTX, ['prospect.P1']) as { deliveries: Record<string, unknown>[] };
    expect(patch.deliveries[0]).toMatchObject({ personKey: 'prospect.P1', channels: ['email'], name: '' });
    expect(patch.deliveries[1]).toMatchObject({ personKey: 'PK-7', name: 'Eva' });
  });
});
