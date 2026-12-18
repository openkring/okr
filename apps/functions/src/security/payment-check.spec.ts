import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SecurityActivityCollection, UserCollection } from '@okr/shared-models';
import type { SecurityActivityModel } from '@okr/shared-models';
import { FakeFirestore } from './testing/firestore-fake';
import type { RaiseEventInput } from './events';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));

const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: log }));

vi.mock('./geo', () => ({
  EMPTY_GEO: { country: '', asn: 0, asnOrg: '' },
  geoLookup: async () => ({ country: '', asn: 0, asnOrg: '' }),
}));

const raiseMock = vi.hoisted(() => ({ raise: vi.fn() }));
vi.mock('./raise-and-notify', () => ({ raiseAndNotify: (input: RaiseEventInput) => raiseMock.raise(input) }));

import { ibanHashOf, recordPaymentRelease } from './payment-check';
import type { PaymentReleaseInput } from './payment-check';

const NOW = new Date('2026-12-14T10:15:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const IBAN = 'CH93 0076 2011 6238 5295 7';
let db: FakeFirestore;

const raised = (): RaiseEventInput[] => raiseMock.raise.mock.calls.map((c) => c[0] as RaiseEventInput);
const activities = (): SecurityActivityModel[] =>
  db.ids(SecurityActivityCollection).map((id) => db.dump(`${SecurityActivityCollection}/${id}`) as unknown as SecurityActivityModel);

const daysAgo = (n: number): string => new Date(NOW.getTime() - n * DAY).toISOString();
const seedActivity = (id: string, a: Partial<SecurityActivityModel>): void =>
  db.seed(`${SecurityActivityCollection}/${id}`, { tenants: ['scs'], uid: '', details: {}, ...a } as Record<string, unknown>);

const release = (over: Partial<PaymentReleaseInput> = {}): PaymentReleaseInput => ({
  uid: 't1', tenantId: 'scs', books: 'gss', orderKey: 'o1', ibans: [IBAN], ip: '1.2.3.4', userAgent: 'ua',
  functionName: 'approvePaymentOrder', ...over,
});

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  raiseMock.raise.mockReset().mockResolvedValue(undefined);
  log.warn.mockReset();
  db.seed(`${UserCollection}/t1`, { tenants: ['scs'], personKey: 'p1', roles: { treasurer: true } });
});

describe('ibanHashOf', () => {
  it('normalises case and whitespace before hashing', () => {
    expect(ibanHashOf('ch93 0076 2011 6238 5295 7')).toBe(ibanHashOf('CH9300762011623852957'));
    expect(ibanHashOf('CH9300762011623852957')).toHaveLength(16);
  });

  it('strips dashes as well', () => {
    expect(ibanHashOf('CH93-0076-2011-6238-5295-7')).toBe(ibanHashOf('CH9300762011623852957'));
  });

  it("gives '' for an empty IBAN", () => {
    expect(ibanHashOf('')).toBe('');
    expect(ibanHashOf('   ')).toBe('');
  });
});

describe('recordPaymentRelease', () => {
  it('records a paymentRelease with the books and the order, without any IBAN, and raises nothing', async () => {
    await recordPaymentRelease(release());
    expect(raised()).toHaveLength(0);
    const [a] = activities();
    expect(a).toMatchObject({ type: 'paymentRelease', uid: 't1', tenants: ['scs'], functionName: 'approvePaymentOrder' });
    expect(a.details).toMatchObject({ books: 'gss', orderKey: 'o1', count: '1' });
    const stored = JSON.stringify(a);
    expect(stored).not.toContain('CH93');
    expect(stored).not.toContain('CH9300762011623852957');
  });

  it('F1: paying an IBAN changed 3 days ago raises ibanThenPayment (80)', async () => {
    seedActivity('c1', { type: 'bankDetailChange', at: daysAgo(3), details: { ibanHash: ibanHashOf('CH9300762011623852957') } });
    seedActivity('r0', { type: 'paymentRelease', uid: 't1', at: daysAgo(30), details: { books: 'gss' } });
    await recordPaymentRelease(release());
    expect(raised()).toHaveLength(1);
    const e = raised()[0];
    expect(e).toMatchObject({ type: 'paymentFraud', subject: 't1', rules: ['ibanThenPayment'], score: 80 });
    expect(e.fields.details).toMatchObject({ books: 'gss', orderKey: 'o1', ibanHash: ibanHashOf(IBAN) });
    expect(JSON.stringify(e)).not.toContain('CH93');
  });

  it('F1: an IBAN changed 8 days ago does not fire', async () => {
    seedActivity('c1', { type: 'bankDetailChange', at: daysAgo(8), details: { ibanHash: ibanHashOf(IBAN) } });
    seedActivity('r0', { type: 'paymentRelease', uid: 't1', at: daysAgo(30), details: { books: 'gss' } });
    await recordPaymentRelease(release());
    expect(raised()).toHaveLength(0);
  });

  it('F1: a change of another IBAN does not fire', async () => {
    seedActivity('c1', { type: 'bankDetailChange', at: daysAgo(1), details: { ibanHash: ibanHashOf('DE89370400440532013000') } });
    seedActivity('r0', { type: 'paymentRelease', uid: 't1', at: daysAgo(30), details: { books: 'gss' } });
    await recordPaymentRelease(release());
    expect(raised()).toHaveLength(0);
  });

  it('F2: the first release by a new holder of books with an earlier holder raises paymentNewHolder (40)', async () => {
    seedActivity('r0', { type: 'paymentRelease', uid: 'old', at: daysAgo(20), details: { books: 'gss' } });
    await recordPaymentRelease(release());
    expect(raised()).toHaveLength(1);
    expect(raised()[0]).toMatchObject({ type: 'paymentFraud', rules: ['paymentNewHolder'], score: 40 });
  });

  it('F2: the very first release of the books, or a holder who released before, does not fire', async () => {
    await recordPaymentRelease(release());
    expect(raised()).toHaveLength(0);
    seedActivity('r0', { type: 'paymentRelease', uid: 'old', at: daysAgo(20), details: { books: 'gss' } });
    await recordPaymentRelease(release({ orderKey: 'o2' }));
    expect(raised()).toHaveLength(0);
  });

  it('F2: an earlier holder of other books does not count', async () => {
    seedActivity('r0', { type: 'paymentRelease', uid: 'old', at: daysAgo(20), details: { books: 'scs' } });
    await recordPaymentRelease(release());
    expect(raised()).toHaveLength(0);
  });

  it('F1 and F2 together add up to 120', async () => {
    seedActivity('c1', { type: 'bankDetailChange', at: daysAgo(3), details: { ibanHash: ibanHashOf(IBAN) } });
    seedActivity('r0', { type: 'paymentRelease', uid: 'old', at: daysAgo(20), details: { books: 'gss' } });
    await recordPaymentRelease(release());
    expect(raised()[0]).toMatchObject({ rules: ['ibanThenPayment', 'paymentNewHolder'], score: 120 });
  });

  it('F1: approve, then generate fires once', async () => {
    seedActivity('c1', { type: 'bankDetailChange', at: daysAgo(3), details: { ibanHash: ibanHashOf(IBAN) } });
    seedActivity('r0', { type: 'paymentRelease', uid: 't1', at: daysAgo(30), details: { books: 'gss', orderKey: 'o0' } });
    await recordPaymentRelease(release());
    vi.setSystemTime(new Date(NOW.getTime() + 60_000));
    await recordPaymentRelease(release({ functionName: 'generatePain001' }));
    expect(raised()).toHaveLength(1);
    expect(raised()[0].rules).toEqual(['ibanThenPayment']);
  });

  it('F1: approve, then the IBAN changes, then generate fires again', async () => {
    seedActivity('r0', { type: 'paymentRelease', uid: 't1', at: daysAgo(30), details: { books: 'gss', orderKey: 'o0' } });
    seedActivity('c1', { type: 'bankDetailChange', at: daysAgo(3), details: { ibanHash: ibanHashOf(IBAN) } });
    await recordPaymentRelease(release());
    vi.setSystemTime(new Date(NOW.getTime() + 60 * 60_000));
    seedActivity('c2', { type: 'bankDetailChange', at: new Date(NOW.getTime() + 30 * 60_000).toISOString(), details: { ibanHash: ibanHashOf(IBAN) } });
    await recordPaymentRelease(release({ functionName: 'generatePain001' }));
    expect(raised()).toHaveLength(2);
    expect(raised()[1].rules).toEqual(['ibanThenPayment']);
  });

  it('F1: approve with IBAN A, then the order gains a recently changed IBAN B: fires for B', async () => {
    const B = 'DE89370400440532013000';
    seedActivity('r0', { type: 'paymentRelease', uid: 't1', at: daysAgo(30), details: { books: 'gss', orderKey: 'o0' } });
    seedActivity('c1', { type: 'bankDetailChange', at: daysAgo(3), details: { ibanHash: ibanHashOf(IBAN) } });
    seedActivity('c2', { type: 'bankDetailChange', at: daysAgo(2), details: { ibanHash: ibanHashOf(B) } });
    await recordPaymentRelease(release());
    expect(activities().find((a) => a.functionName === 'approvePaymentOrder')?.details['ibanHashes']).toBe(ibanHashOf(IBAN));
    vi.setSystemTime(new Date(NOW.getTime() + 60_000));
    await recordPaymentRelease(release({ functionName: 'generatePain001', ibans: [IBAN, B] }));
    expect(raised()).toHaveLength(2);
    expect(raised()[1].fields.details).toMatchObject({ ibanHash: ibanHashOf(B) });
  });

  it('F1 reads more than 30 hashes in chunks and finds a change in the second chunk', async () => {
    const ibans = Array.from({ length: 45 }, (_, n) => `CH00TEST${String(n).padStart(4, '0')}`);
    // the IBAN whose hash sorts last lands in the second chunk
    const last = [...ibans].sort((a, b) => (ibanHashOf(a) < ibanHashOf(b) ? -1 : 1))[44];
    seedActivity('c1', { type: 'bankDetailChange', at: daysAgo(1), details: { ibanHash: ibanHashOf(last) } });
    seedActivity('r0', { type: 'paymentRelease', uid: 't1', at: daysAgo(30), details: { books: 'gss', orderKey: 'o0' } });
    const queryProto = Object.getPrototypeOf(db.collection('x').where('a', '==', 1)) as { where: (...a: unknown[]) => unknown };
    const whereSpy = vi.spyOn(queryProto, 'where');
    await recordPaymentRelease(release({ ibans }));
    const inSizes = whereSpy.mock.calls.filter((c) => c[1] === 'in').map((c) => (c[2] as unknown[]).length);
    whereSpy.mockRestore();
    expect(inSizes).toEqual([30, 15]);
    expect(raised()).toHaveLength(1);
    expect(raised()[0].fields.details).toMatchObject({ ibanHash: ibanHashOf(last) });
    expect(activities().find((a) => a.type === 'paymentRelease' && a.details['orderKey'] === 'o1')?.details['ibanHashes'].split(','))
      .toHaveLength(45);
  });

  it('F1 still matches behind 600 unrelated IBAN changes (read by hash)', async () => {
    for (let n = 0; n < 600; n++) {
      seedActivity(`x${n}`, { type: 'bankDetailChange', at: daysAgo(1), details: { ibanHash: `noise${n}` } });
    }
    seedActivity('c1', { type: 'bankDetailChange', at: daysAgo(6), details: { ibanHash: ibanHashOf(IBAN) } });
    seedActivity('r0', { type: 'paymentRelease', uid: 't1', at: daysAgo(30), details: { books: 'gss' } });
    await recordPaymentRelease(release());
    expect(raised()[0]).toMatchObject({ rules: ['ibanThenPayment'], score: 80 });
    expect(raised()[0].fields.details['checkIncomplete']).toBeUndefined();
  });

  it('F2 reads the releases of these books only: other books cannot push the earlier holder out', async () => {
    for (let n = 0; n < 600; n++) {
      seedActivity(`y${n}`, { type: 'paymentRelease', uid: `u${n}`, at: daysAgo(1), details: { books: 'other' } });
    }
    seedActivity('r0', { type: 'paymentRelease', uid: 'old', at: daysAgo(60), details: { books: 'gss' } });
    await recordPaymentRelease(release());
    expect(raised()[0]).toMatchObject({ rules: ['paymentNewHolder'], score: 40 });
  });

  it('a capped read raises with checkIncomplete', async () => {
    for (let n = 0; n < 500; n++) {
      seedActivity(`y${n}`, { type: 'paymentRelease', uid: 't1', at: daysAgo(1), details: { books: 'gss' } });
    }
    await recordPaymentRelease(release());
    expect(raised()).toHaveLength(1);
    expect(raised()[0]).toMatchObject({ type: 'paymentFraud', rules: [], score: 0 });
    expect(raised()[0].fields.details).toMatchObject({ checkIncomplete: 'true' });
  });

  it('a failed read raises with checkIncomplete (score 0: info) instead of passing as clean', async () => {
    const collection = db.collection.bind(db);
    db.collection = ((name: string) => {
      const c = collection(name);
      if (name !== SecurityActivityCollection) return c;
      return Object.assign(Object.create(Object.getPrototypeOf(c)), c, { where: () => { throw new Error('down'); } });
    }) as typeof db.collection;
    await recordPaymentRelease(release());
    expect(activities()).toHaveLength(1);
    expect(raised()).toHaveLength(1);
    expect(raised()[0]).toMatchObject({ rules: [], score: 0 });
    expect(raised()[0].fields.details).toMatchObject({ checkIncomplete: 'true' });
  });

  it('without a uid or books records nothing', async () => {
    await recordPaymentRelease(release({ uid: '' }));
    await recordPaymentRelease(release({ books: '' }));
    expect(activities()).toHaveLength(0);
  });

  it('never throws when Firestore fails', async () => {
    dbRef.current = { collection: () => { throw new Error('down'); } };
    await expect(recordPaymentRelease(release())).resolves.toBeUndefined();
    expect(raised()).toHaveLength(0);
  });
});
