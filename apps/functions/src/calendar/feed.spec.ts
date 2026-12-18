import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from '../security/testing/firestore-fake';

// Spec 1.228 I1: ensureCalendarFeedToken logs a persistence finding only when it creates a token.
const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('./index', () => ({ buildICS: vi.fn() }));
vi.mock('../alias/tenant-domains', () => ({ appBaseUrl: vi.fn() }));
vi.mock('../security/server-export', () => ({ originOf: vi.fn(), recordServerExport: vi.fn() }));
const persistence = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('../security/credential-change', () => ({
  callerOriginOf: () => ({ ip: '203.0.113.5', userAgent: 'UA' }),
  recordPersistence: (i: unknown) => persistence.record(i),
}));

import { ensureCalendarFeedToken } from './feed';

let db: FakeFirestore;
const call = (data: object = {}) =>
  ensureCalendarFeedToken.run({ app: {}, auth: { uid: 'u1', token: {} }, data, rawRequest: { headers: {} } } as never);

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  persistence.record.mockReset().mockResolvedValue(undefined);
  db.seed('users/u1', { personKey: 'p1', tenants: ['scs'] });
});

describe('ensureCalendarFeedToken persistence log', () => {
  it('a newly created token is logged as calendarFeed', async () => {
    const { token } = await call();
    expect(token).toHaveLength(32);
    expect(persistence.record).toHaveBeenCalledTimes(1);
    expect(persistence.record.mock.calls[0][0]).toMatchObject({ uid: 'u1', tenantId: 'scs', kind: 'calendarFeed', functionName: 'ensureCalendarFeedToken' });
  });

  it('an existing token is returned without a log', async () => {
    db.seed('calendarFeeds/existingToken', { uid: 'u1', personKey: 'p1', tenantId: 'scs', createdAt: '20261201' });
    const { token } = await call();
    expect(token).toBe('existingToken');
    expect(persistence.record).not.toHaveBeenCalled();
  });

  it('a regenerated token is logged', async () => {
    db.seed('calendarFeeds/existingToken', { uid: 'u1', personKey: 'p1', tenantId: 'scs', createdAt: '20261201' });
    const { token } = await call({ regenerate: true });
    expect(token).not.toBe('existingToken');
    expect(persistence.record).toHaveBeenCalledTimes(1);
  });
});
