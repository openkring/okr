import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AppConfigCollection, KnownNetworksCollection, SecurityActivityCollection, SecurityEventCollection, UserCollection,
} from '@okr/shared-models';
import type { SecurityActivityModel } from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import { FakeFirestore } from './testing/firestore-fake';
import type { RaiseEventInput } from './events';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));

const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: log }));

const geoMock = vi.hoisted(() => ({ geo: { country: 'CH', asn: 3303, asnOrg: 'Swisscom' }, calls: 0 }));
vi.mock('./geo', () => ({
  EMPTY_GEO: { country: '', asn: 0, asnOrg: '' },
  clientIpOf: () => '203.0.113.5',
  geoLookup: async () => { geoMock.calls++; return geoMock.geo; },
}));

const raiseMock = vi.hoisted(() => ({ raise: vi.fn() }));
vi.mock('./raise-and-notify', () => ({ raiseAndNotify: (input: RaiseEventInput) => raiseMock.raise(input) }));

import { recordCredentialChange, recordPersistence } from './credential-change';
import type { CredentialChangeInput, PersistenceInput } from './credential-change';

const NOW = new Date('2026-12-14T10:15:00.000Z');
let db: FakeFirestore;

const activities = (): SecurityActivityModel[] =>
  db.ids(SecurityActivityCollection).map((id) => db.dump(`${SecurityActivityCollection}/${id}`) as unknown as SecurityActivityModel);
const raised = (): RaiseEventInput[] => raiseMock.raise.mock.calls.map((c) => c[0] as RaiseEventInput);

const cred = (over: Partial<CredentialChangeInput> = {}): CredentialChangeInput => ({
  uid: 'u1', tenantId: 'scs', kind: 'passkeyAdded', byUid: 'u1', ip: '203.0.113.5', userAgent: 'UA', functionName: 'passkey', ...over,
});
const pers = (over: Partial<PersistenceInput> = {}): PersistenceInput => ({
  uid: 'u1', tenantId: 'scs', kind: 'carddav', ip: '203.0.113.5', userAgent: 'UA', functionName: 'contactsDavAdmin', ...over,
});
const seedKnown = (...asns: number[]): void => {
  db.seed(`${KnownNetworksCollection}/u1`, {
    asns: asns.map((asn) => ({ asn, firstSeen: NOW.toISOString(), lastSeen: NOW.toISOString() })), devices: [], countries: [],
  });
};

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  geoMock.geo = { country: 'CH', asn: 3303, asnOrg: 'Swisscom' };
  geoMock.calls = 0;
  raiseMock.raise.mockReset().mockResolvedValue(undefined);
  log.warn.mockReset();
  db.seed(`${AppConfigCollection}/scs`, { security: { allowedCountries: ['CH'] } });
  db.seed(`${UserCollection}/u1`, { tenants: ['scs'], personKey: 'p1', roles: { registered: true } });
});
afterEach(() => { vi.useRealTimers(); });

describe('recordCredentialChange', () => {
  it('a plain own passkey added raises credentialChanged (info) with details.kind and no by', async () => {
    await recordCredentialChange(cred());
    expect(activities()).toHaveLength(1);
    expect(activities()[0]).toMatchObject({ type: 'credentialChange', uid: 'u1', personKey: 'p1', country: 'CH', details: { kind: 'passkeyAdded' } });
    expect(activities()[0].details['by']).toBeUndefined();
    expect(raised()).toHaveLength(1);
    expect(raised()[0]).toMatchObject({ type: 'credentialChanged', subject: 'u1', rules: [], score: 0 });
    expect(raised()[0].fields?.details).toEqual({ kind: 'passkeyAdded' });
  });

  it('an own passkey added after a takeover event raises credAfterSuspicious', async () => {
    db.seed(`${SecurityEventCollection}/e1`, {
      uid: 'u1', type: 'signInForeign', severity: 'medium', status: 'open', createdAt: zurichStoreDateTime(new Date(NOW.getTime() - 3_600_000)),
    });
    await recordCredentialChange(cred());
    expect(raised()[0]).toMatchObject({ type: 'credentialChanged', rules: ['credAfterSuspicious'], score: 80 });
  });

  it('a passkey added from a foreign country adds credForeign', async () => {
    geoMock.geo = { country: 'RU', asn: 1234, asnOrg: 'X' };
    await recordCredentialChange(cred());
    expect(raised()[0]).toMatchObject({ type: 'credentialChanged', rules: ['credForeign'], score: 60 });
  });

  it('an admin from a foreign country removing a passkey raises no credForeign and leaves no geo on the row', async () => {
    geoMock.geo = { country: 'RU', asn: 1234, asnOrg: 'X' };
    await recordCredentialChange(cred({ kind: 'passkeyRemoved', byUid: 'admin1', userAgent: 'AdminUA' }));
    expect(activities()).toHaveLength(1);
    expect(activities()[0]).toMatchObject({ uid: 'u1', ip: '', userAgent: '', country: '', asn: 0, asnOrg: '', details: { kind: 'passkeyRemoved', by: 'admin1' } });
    expect(raised()[0]).toMatchObject({ type: 'credentialChanged', rules: [], score: 0 });
    expect(raised()[0].fields).toMatchObject({ ip: '', country: '', asn: 0 });
    expect(geoMock.calls).toBe(0);
  });

  it('an admin removing a passkey sets details.by', async () => {
    await recordCredentialChange(cred({ kind: 'passkeyRemoved', byUid: 'admin1' }));
    expect(activities()[0]).toMatchObject({ uid: 'u1', details: { kind: 'passkeyRemoved', by: 'admin1' } });
    expect(raised()[0].fields?.details).toEqual({ kind: 'passkeyRemoved', by: 'admin1' });
  });

  it('a change from the audit log keeps its time and source and is recorded and raised once per id', async () => {
    const audit = cred({ kind: 'password', source: 'audit', id: 'audit_x', at: new Date('2026-12-14T10:05:00.000Z') });
    await recordCredentialChange(audit);
    await recordCredentialChange(audit);
    expect(db.ids(SecurityActivityCollection)).toEqual(['audit_x']);
    expect(activities()[0]).toMatchObject({ at: '2026-12-14T10:05:00.000Z', details: { kind: 'password', source: 'audit' } });
    expect(raised()).toHaveLength(1);
  });

  it('never throws when recording fails', async () => {
    raiseMock.raise.mockRejectedValue(new Error('boom'));
    await expect(recordCredentialChange(cred())).resolves.toBeUndefined();
  });
});

describe('recordPersistence', () => {
  it('a CardDAV app password mint raises persistence with credentialMinted', async () => {
    await recordPersistence(pers());
    expect(activities()[0]).toMatchObject({ type: 'persistence', uid: 'u1', functionName: 'contactsDavAdmin', details: { kind: 'carddav' } });
    expect(raised()[0]).toMatchObject({ type: 'persistence', subject: 'u1', rules: ['credentialMinted'], score: 40 });
  });

  it('a calendar feed token raises credentialMinted', async () => {
    await recordPersistence(pers({ kind: 'calendarFeed', functionName: 'ensureCalendarFeedToken' }));
    expect(raised()[0]).toMatchObject({ type: 'persistence', rules: ['credentialMinted'] });
  });

  it('Matrix credentials on a known network record nothing', async () => {
    seedKnown(3303);
    await recordPersistence(pers({ kind: 'matrix', functionName: 'getMatrixCredentials' }));
    expect(activities()).toEqual([]);
    expect(raised()).toEqual([]);
  });

  it('Matrix credentials on a new network raise matrixNewNet, with one geo lookup', async () => {
    seedKnown(6830);
    await recordPersistence(pers({ kind: 'matrix', functionName: 'getMatrixCredentials' }));
    expect(activities()[0]).toMatchObject({ type: 'persistence', asn: 3303, details: { kind: 'matrix' } });
    expect(raised()[0]).toMatchObject({ type: 'persistence', rules: ['matrixNewNet'], score: 30 });
    expect(geoMock.calls).toBe(1);
  });

  it('two Matrix calls in the same hour from one new ASN give one activity and one raise', async () => {
    seedKnown(6830);
    await recordPersistence(pers({ kind: 'matrix' }));
    await recordPersistence(pers({ kind: 'matrix' }));
    expect(activities()).toHaveLength(1);
    expect(db.ids(SecurityActivityCollection)[0]).toMatch(/^matrix_[0-9a-f]{16}_3303_2026121410$/);
    expect(raised()).toHaveLength(1);
  });

  it('Matrix credentials with unreadable known networks record nothing', async () => {
    seedKnown(6830);
    const orig = db.collection.bind(db);
    vi.spyOn(db, 'collection').mockImplementation(((path: string) => {
      if (path === KnownNetworksCollection) throw new Error('unavailable');
      return orig(path);
    }) as typeof db.collection);
    await recordPersistence(pers({ kind: 'matrix' }));
    expect(activities()).toEqual([]);
    expect(raised()).toEqual([]);
  });

  it('Matrix credentials with no known networks (or an unknown ASN) record nothing', async () => {
    await recordPersistence(pers({ kind: 'matrix' }));
    seedKnown(6830);
    geoMock.geo = { country: '', asn: 0, asnOrg: '' };
    await recordPersistence(pers({ kind: 'matrix' }));
    expect(activities()).toEqual([]);
    expect(raised()).toEqual([]);
  });
});
