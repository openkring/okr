import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AppConfigCollection, KnownNetworksCollection, SecurityActivityCollection, SecurityCountersCollection, SecurityEventCollection, UserCollection,
} from '@okr/shared-models';
import type { SecurityActivityModel } from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import { FakeDocRef, FakeFirestore, FakeQuery } from './testing/firestore-fake';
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

import { hash16 } from './counters';
import { handleLogActivity } from './log-activity';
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

/** an earlier pii export (two days ago), so E4 firstExport stays quiet */
const seedPiiExport = (): void => {
  db.seed(`${SecurityActivityCollection}/old`, {
    type: 'export', tenants: ['scs'], uid: 'u1', at: new Date(NOW.getTime() - 48 * 3_600_000).toISOString(),
    details: { kind: 'csv', pii: 'true', rows: '1' },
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

  it('records one activity for the same onceKey and network twice in one hour, adding the rows', async () => {
    const onceKey = `ics_${hash16('u1')}`;
    await recordServerExport(exp({ kind: 'ics', feature: 'calendarFeed', pii: false, rows: 4, onceKey }));
    await recordServerExport(exp({ kind: 'ics', feature: 'calendarFeed', pii: false, rows: 4, onceKey }));
    expect(activities().map((a) => a.okey)).toEqual([`${onceKey}_3303_2026121410`]);
    expect(activities()[0].details).toMatchObject({ rows: '8' });
  });

  it('raises a repeating export only when a rule fires, and records it always', async () => {
    await recordServerExport(exp({ kind: 'ics', feature: 'calendarFeed', pii: false, onceKey: 'ics_x' }));
    expect(activities()).toHaveLength(1);
    expect(raised()).toHaveLength(0);
  });

  it('keys the claim by country, else noasn, when the ASN is unknown', async () => {
    geoMock.geo = { country: 'CH', asn: 0, asnOrg: '' };
    await recordServerExport(exp({ kind: 'ics', pii: false, onceKey: 'ics_x' }));
    geoMock.geo = { country: '', asn: 0, asnOrg: '' };
    await recordServerExport(exp({ kind: 'ics', pii: false, onceKey: 'ics_x' }));
    expect(activities().map((a) => a.okey).sort()).toEqual(['ics_x_CH_2026121410', 'ics_x_noasn_2026121410']);
  });

  it('judges a second network in the same hour on its own and raises carddavNew for an unknown one', async () => {
    db.seed(`${KnownNetworksCollection}/u1`, { asns: [{ asn: 3303, firstSeen: NOW.toISOString(), lastSeen: NOW.toISOString() }], devices: [], countries: [] });
    seedPiiExport();
    const onceKey = `carddav_${hash16('u1')}`;
    await recordServerExport(exp({ kind: 'carddav', feature: 'contactsDav', rows: 3, onceKey }));
    expect(raised()).toHaveLength(0);
    geoMock.geo = { country: 'CH', asn: 6830, asnOrg: 'Sunrise' };
    await recordServerExport(exp({ kind: 'carddav', feature: 'contactsDav', rows: 3, onceKey }));
    expect(activities()).toHaveLength(3); // the seeded one and one per network
    expect(raised()).toHaveLength(1);
    expect(raised()[0].rules).toEqual(['carddavNew']);
  });

  it('raises E1 exactly once when 60 CardDAV batches of 10 cards cross 500 rows in one hour', async () => {
    seedPiiExport();
    const onceKey = `carddav_${hash16('u1')}`;
    for (let i = 0; i < 60; i++) await recordServerExport(exp({ kind: 'carddav', feature: 'contactsDav', rows: 10, onceKey }));
    expect(activities().find((a) => a.okey === `${onceKey}_3303_2026121410`)?.details).toMatchObject({ rows: '600' });
    expect(raised()).toHaveLength(1);
    expect(raised()[0]).toMatchObject({ type: 'exportBurst', rules: ['exportBurst'], count: 500 });
  });

  it('raises E1 when the hour\'s pii rows cross 500 spread over two networks (bucket totals stay below)', async () => {
    seedPiiExport();
    const A = { country: 'CH', asn: 3303, asnOrg: 'Swisscom' };
    const B = { country: 'CH', asn: 6830, asnOrg: 'Sunrise' };
    db.seed(`${KnownNetworksCollection}/u1`, {
      asns: [A, B].map((n) => ({ asn: n.asn, firstSeen: NOW.toISOString(), lastSeen: NOW.toISOString() })), devices: [], countries: [],
    });
    for (let i = 0; i < 30; i++) {
      for (const net of [A, B]) {
        geoMock.geo = net;
        await recordServerExport(exp({ kind: 'carddav', feature: 'contactsDav', rows: 10, onceKey: 'carddav_x' }));
      }
    }
    expect(activities().filter((a) => a.okey.startsWith('carddav_x')).map((a) => a.details?.['rows'])).toEqual(['300', '300']);
    expect(raised()).toHaveLength(1);
    expect(raised()[0]).toMatchObject({ type: 'exportBurst', count: 500 });
  });

  it('adds the rows of a first call that loses the create race to the claim', async () => {
    const id = 'ics_x_3303_2026121410';
    const path = `${SecurityActivityCollection}/${id}`;
    const realGet = FakeDocRef.prototype.get;
    // the claim appears between this call's existence check and its create (a parallel first call won)
    const spy = vi.spyOn(FakeDocRef.prototype, 'get').mockImplementation(async function (this: FakeDocRef) {
      const snap = await realGet.call(this);
      if (this.path === path) {
        spy.mockRestore();
        db.seed(path, { type: 'export', tenants: ['scs'], uid: 'u1', at: NOW.toISOString(), details: { pii: 'false', rows: '5' } });
      }
      return snap;
    });
    await recordServerExport(exp({ kind: 'ics', pii: false, rows: 3, onceKey: 'ics_x' }));
    expect(activities().map((a) => [a.okey, a.details?.['rows']])).toEqual([[id, '8']]);
  });

  it('looks the network up once per export', async () => {
    await recordServerExport(exp({ kind: 'carddav', rows: 3, onceKey: 'carddav_x' }));
    await recordServerExport(exp({ kind: 'pdf' }));
    expect(geoMock.calls).toBe(2);
  });

  it('re-judges exactly once when two concurrent repeats cross E1 together', async () => {
    seedPiiExport();
    const onceKey = 'carddav_x';
    for (let i = 0; i < 49; i++) await recordServerExport(exp({ kind: 'carddav', feature: 'contactsDav', rows: 10, onceKey }));
    expect(raised()).toHaveLength(0);
    await Promise.all([
      recordServerExport(exp({ kind: 'carddav', feature: 'contactsDav', rows: 10, onceKey })),
      recordServerExport(exp({ kind: 'carddav', feature: 'contactsDav', rows: 10, onceKey })),
    ]);
    expect(db.dump(`${SecurityCountersCollection}/exportRows_${hash16('u1')}_2026121410`)).toMatchObject({ kind: 'exportRows', rows: 510 });
    expect(raised()).toHaveLength(1);
    expect(raised()[0]).toMatchObject({ type: 'exportBurst', count: 500 });
  });

  it('crosses E1 although 600 unrelated activities in the hour truncate the loaded list', async () => {
    seedPiiExport();
    for (let i = 0; i < 600; i++) {
      db.seed(`${SecurityActivityCollection}/noise${i}`, {
        type: 'session', tenants: ['scs'], uid: 'u1', at: new Date(NOW.getTime() - (i % 50) * 1000).toISOString(), details: {},
      });
    }
    for (let i = 0; i < 60; i++) await recordServerExport(exp({ kind: 'carddav', feature: 'contactsDav', rows: 10, onceKey: 'carddav_x' }));
    // (the flood also hides the seeded older export, so the first sync raises E4 firstExport; only E1 is asserted)
    const bursts = raised().filter((r) => r.rules.includes('exportBurst'));
    expect(bursts).toHaveLength(1);
    expect(bursts[0]).toMatchObject({ type: 'exportBurst', count: 500 });
  });

  it('still records the export when the counter transaction rejects', async () => {
    db.runTransaction = () => Promise.reject(new Error('contention'));
    await expect(recordServerExport(exp({ rows: 3 }))).resolves.toBeUndefined();
    expect(activities()).toHaveLength(1);
    expect(activities()[0].details).toMatchObject({ rows: '3' });
    expect(raised()).toHaveLength(1);
  });

  it('crosses E1 with 499 rows in the previous UTC hour and 1 in the current one', async () => {
    seedPiiExport();
    db.seed(`${SecurityCountersCollection}/exportRows_${hash16('u1')}_2026121409`, { kind: 'exportRows', hour: '2026121409', rows: 499 });
    await recordServerExport(exp({ rows: 1 }));
    expect(raised()[0]).toMatchObject({ type: 'exportBurst' });
    expect(raised()[0].rules).toContain('exportBurst');
  });

  it('counts a client pii export (logActivity) toward a later server-export crossing', async () => {
    seedPiiExport();
    await handleLogActivity({
      auth: { uid: 'u1', token: {} },
      data: { type: 'export', tenantId: 'scs', kind: 'csv', feature: 'members', pii: true, rows: 495 },
      rawRequest: { headers: { 'user-agent': 'UA' }, ip: '203.0.113.5' },
    });
    expect(db.dump(`${SecurityCountersCollection}/exportRows_${hash16('u1')}_2026121410`)).toMatchObject({ rows: 495 });
    expect(raised().filter((r) => r.rules.includes('exportBurst'))).toHaveLength(0);
    // the activity sum is cut by passing no past rows: only the counter can carry the client's 495
    db.remove(`${SecurityActivityCollection}/${activities().find((a) => a.functionName === 'logActivity')?.okey}`);
    await recordServerExport(exp({ kind: 'carddav', feature: 'contactsDav', rows: 10, onceKey: 'carddav_x' }));
    const bursts = raised().filter((r) => r.rules.includes('exportBurst'));
    expect(bursts).toHaveLength(1);
  });

  it('does not raise repeats below the E1 row threshold', async () => {
    seedPiiExport();
    for (let i = 0; i < 40; i++) await recordServerExport(exp({ kind: 'carddav', feature: 'contactsDav', rows: 10, onceKey: 'carddav_x' }));
    expect(raised()).toHaveLength(0);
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

  it('loads no activities or events for a non-pii repeating export (the ics feed)', async () => {
    const queries = vi.spyOn(FakeQuery.prototype, 'get');
    try {
      await recordServerExport(exp({ kind: 'ics', pii: false, rows: 40, onceKey: 'ics_u1' }));
      await recordServerExport(exp({ kind: 'ics', pii: false, rows: 40, onceKey: 'ics_u1' }));
      const paths = queries.mock.contexts.map((q) => (q as FakeQuery).path);
      expect(paths).not.toContain(SecurityActivityCollection);
      expect(paths).not.toContain(SecurityEventCollection);
    } finally {
      queries.mockRestore();
    }
    expect(activities()).toHaveLength(1);
    expect(activities()[0]).toMatchObject({ personKey: 'p1', details: { kind: 'ics', pii: 'false', rows: '80' } });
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
