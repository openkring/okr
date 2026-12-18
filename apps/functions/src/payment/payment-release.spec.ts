import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BankProfileCollection, PaymentCollection, PaymentOrderCollection } from '@okr/shared-models';
import { FakeFirestore } from '../security/testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin', () => ({ firestore: () => dbRef.current, default: { firestore: () => dbRef.current } }));
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (_o: unknown, h: unknown) => h,
  HttpsError: class HttpsError extends Error { constructor(public code: string, m: string) { super(m); } },
}));
vi.mock('@okr/shared-util-functions', () => ({
  checkAppCheckToken: vi.fn(), checkAuthentication: vi.fn(), checkRoles: vi.fn(async () => undefined),
  getCallerTenantId: vi.fn(async () => 'scs'),
}));
const blocker = vi.hoisted(() => ({ value: '' }));
vi.mock('@okr/finance-payment-util', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@okr/finance-payment-util')>()),
  approveBlocker: () => blocker.value,
  buildPain001Xml: () => '<xml/>',
}));
const release = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('../security/payment-check', () => ({ recordPaymentRelease: (i: unknown) => release.record(i) }));
vi.mock('../security/credential-change', () => ({ callerOriginOf: () => ({ ip: '1.2.3.4', userAgent: 'ua' }) }));

import { approvePaymentOrder } from './approve-payment-order';
import { generatePain001 } from './generate-pain001';

type Handler = (req: unknown) => Promise<unknown>;
const approve = approvePaymentOrder as unknown as Handler;
const generate = generatePain001 as unknown as Handler;
const req = { auth: { uid: 't1', token: {} }, data: { paymentOrderKey: 'o1' }, rawRequest: { headers: {} } };

let db: FakeFirestore;

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  blocker.value = '';
  release.record.mockReset().mockResolvedValue(undefined);
  db.seed(`${PaymentOrderCollection}/o1`, {
    tenants: ['scs'], accountingTenantId: 'gss', status: 'draft', debitAccountKey: 'acc1', messageId: 'm1', executionDate: '20261220',
  });
  db.seed(`${PaymentCollection}/p1`, {
    tenants: ['scs'], paymentOrderKey: 'o1', accountingTenantId: 'gss', status: 'draft', recipientIban: 'CH5604835012345678009',
  });
  db.seed(`${BankProfileCollection}/b1`, { tenants: ['scs'], accountKey: 'acc1', iban: 'CH9300762011623852957' });
});

describe('approvePaymentOrder records the release', () => {
  it('after success, with the books of the order (not the app tenant) and the recipient IBANs', async () => {
    await expect(approve(req)).resolves.toEqual({ ok: true });
    expect(release.record).toHaveBeenCalledTimes(1);
    expect(release.record.mock.calls[0][0]).toMatchObject({
      uid: 't1', tenantId: 'scs', books: 'gss', orderKey: 'o1', ibans: ['CH5604835012345678009'], functionName: 'approvePaymentOrder',
    });
  });

  it('not when the approval fails', async () => {
    blocker.value = 'not-ready';
    await expect(approve(req)).rejects.toThrow('not-ready');
    expect(release.record).not.toHaveBeenCalled();
  });

  it('a failing record does not change the answer', async () => {
    release.record.mockRejectedValue(new Error('down'));
    await expect(approve(req)).resolves.toEqual({ ok: true });
  });
});

describe('generatePain001 records the release', () => {
  it('after success, with the books of the order', async () => {
    await db.collection(PaymentOrderCollection).doc('o1').update({ status: 'approved' });
    await db.collection(PaymentCollection).doc('p1').update({ status: 'approved' });
    await expect(generate(req)).resolves.toEqual({ xml: '<xml/>' });
    expect(release.record).toHaveBeenCalledTimes(1);
    expect(release.record.mock.calls[0][0]).toMatchObject({
      uid: 't1', tenantId: 'scs', books: 'gss', orderKey: 'o1', ibans: ['CH5604835012345678009'], functionName: 'generatePain001',
    });
  });

  it('not when the order is not approved', async () => {
    await expect(generate(req)).rejects.toThrow();
    expect(release.record).not.toHaveBeenCalled();
  });
});
