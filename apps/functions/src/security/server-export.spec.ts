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

const geoMock = vi.hoisted(() => ({ geo: { country: 'CH', asn: 3303, asnOrg: 'Swisscom' } }));
vi.mock('./geo', () => ({
  EMPTY_GEO: { country: '', asn: 0, asnOrg: '' },
  geoLookup: async () => geoMock.geo,
}));

const raiseMock = vi.hoisted(() => ({ raise: vi.fn() }));
vi.mock('./raise-and-notify', () => ({ raiseAndNotify: (input: RaiseEventInput) => raiseMock.raise(input) }));

import { hash16 } from './counters';
import { recordServerExport } from './server-export';
import type { ServerExport } from './server-export';

const NOW = new Date('2026-12-14T10:15:00.000Z');
let db: FakeFirestore;

const activities = (): SecurityActivityModel[] =>
  db.ids(SecurityActivityCollection).map((id) => ({ ...db.dump(`${SecurityActivityCollection}/${id}`), okey: id }) as unknown as SecurityActivityModel);
const raised = (): RaiseEventInput[] => raiseMock.raise.mock.calls.map((c) => c[0] as RaiseEventInput);

const exp = (over: Partial<ServerExport> = {}): ServerExport => ({
  uid: 'u1', tenantId: 'scs', kind: 'pdf', feature: 'ownData', pii: true, rows: 1, ip: '203.0.113.5',
  userAgent: 'UA', functionName: 'exportMyData', ...over,
});

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  geoMock.geo = { country: 'CH', asn: 3303, asnOrg: 'Swisscom' };
  raiseMock.raise.mockReset().mockResolvedValue(undefined);
  log.warn.mockReset();
  db.seed(`${AppConfigCollection}/scs`, { security: { allowedCountries: ['CH'] } });
  db.seed(`${UserCollection}/u1`, { tenants: ['scs'], personKey: 'p1', roles: { registered: true } });
});
afterEach(() => { vi.useRealTimers(); });

describe('recordServerExport', () => {
  it('records the export with its details and raises it', async () => {
    await recordServerExport(exp({ impersonatedBy: 'admin1' }));
    const [act] = activities();
    expect(act).toMatchObject({
      type: 'export', uid: 'u1', personKey: 'p1', tenants: ['scs'], ip: '203.0.113.5', country: 'CH', asn: 3303,
      userAgent: 'UA', functionName: 'exportMyData', impersonatedBy: 'admin1',
      details: { kind: 'pdf', feature: 'ownData', pii: 'true', rows: '1' },
    });
    expect(raised()).toHaveLength(1);
    expect(raised()[0]).toMatchObject({ subject: 'u1', count: 1, activityKey: act.okey });
  });

  it('raises exportAfterSuspicious after a takeover event', async () => {
    db.seed(`${SecurityEventCollection}/e1`, {
      uid: 'u1', type: 'signInForeign', severity: 'medium', status: 'open', createdAt: zurichStoreDateTime(new Date(NOW.getTime() - 3_600_000)),
    });
    await recordServerExport(exp());
    expect(raised()[0]).toMatchObject({ type: 'exportAfterSuspicious' });
    expect(raised()[0].rules).toContain('exportAfterSuspicious');
  });

  it('records one activity for the same onceKey twice in one hour', async () => {
    const onceKey = `ics_${hash16('u1')}`;
    await recordServerExport(exp({ kind: 'ics', feature: 'calendarFeed', pii: false, onceKey }));
    await recordServerExport(exp({ kind: 'ics', feature: 'calendarFeed', pii: false, onceKey }));
    expect(activities().map((a) => a.okey)).toEqual([`${onceKey}_2026121410`]);
    expect(raised()).toHaveLength(1);
  });

  it('records the same onceKey again in the next UTC hour', async () => {
    const onceKey = `ics_${hash16('u1')}`;
    await recordServerExport(exp({ kind: 'ics', pii: false, onceKey }));
    vi.setSystemTime(new Date('2026-12-14T11:00:00.000Z'));
    await recordServerExport(exp({ kind: 'ics', pii: false, onceKey }));
    expect(activities()).toHaveLength(2);
  });

  it('raises carddavNew for a CardDAV sync from an unknown ASN', async () => {
    db.seed(`${KnownNetworksCollection}/u1`, { asns: [{ asn: 3303, firstSeen: NOW.toISOString(), lastSeen: NOW.toISOString() }], devices: [], countries: [] });
    geoMock.geo = { country: 'CH', asn: 6830, asnOrg: 'Sunrise' };
    await recordServerExport(exp({ kind: 'carddav', feature: 'contactsDav', rows: 3, onceKey: `carddav_${hash16('u1')}` }));
    expect(raised()[0].rules).toContain('carddavNew');
  });

  it('does not raise carddavNew from a known ASN or when the known networks are empty', async () => {
    await recordServerExport(exp({ kind: 'carddav', feature: 'contactsDav', rows: 3 }));
    expect(raised()[0].rules).not.toContain('carddavNew');
    db.seed(`${KnownNetworksCollection}/u1`, { asns: [{ asn: 3303, firstSeen: NOW.toISOString(), lastSeen: NOW.toISOString() }], devices: [], countries: [] });
    await recordServerExport(exp({ kind: 'carddav', feature: 'contactsDav', rows: 3 }));
    expect(raised()[1].rules).not.toContain('carddavNew');
  });

  it('leaves the caller resolved when Firestore throws', async () => {
    dbRef.current = {
      collection: () => { throw new Error('firestore down'); },
      runTransaction: () => { throw new Error('firestore down'); },
      getAll: () => { throw new Error('firestore down'); },
    };
    await expect(recordServerExport(exp({ onceKey: 'x' }))).resolves.toBeUndefined();
    await expect(recordServerExport(exp({ kind: 'carddav' }))).resolves.toBeUndefined();
  });
});
