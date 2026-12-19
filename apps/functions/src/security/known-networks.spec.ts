import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KnownNetworksCollection } from '@okr/shared-models';
import { FakeFirestore } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => dbRef.current }));

import { allowCountryOnce, loadKnownNetworks, permitsOf, rememberNetwork } from './known-networks';

let db: FakeFirestore;
beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T10:00:00.000Z'));
});
afterEach(() => { vi.useRealTimers(); });

const NOW = '2026-12-14T10:00:00.000Z';

describe('loadKnownNetworks', () => {
  it('is empty for a user without a record', async () => {
    expect(await loadKnownNetworks('u1')).toEqual({ asns: [], devices: [] });
  });

  it('returns what rememberNetwork stored', async () => {
    await rememberNetwork('u1', 3303, 'chrome|macos|web', NOW, 'CH');
    expect(await loadKnownNetworks('u1')).toEqual({ asns: [3303], devices: ['chrome|macos|web'] });
  });
});

describe('rememberNetwork', () => {
  it('updates lastSeen and keeps firstSeen of a known entry', async () => {
    await rememberNetwork('u1', 3303, 'chrome|macos|web', '2026-12-01T10:00:00.000Z');
    await rememberNetwork('u1', 3303, 'chrome|macos|web', NOW);
    const doc = db.dump(`${KnownNetworksCollection}/u1`) as { asns: { asn: number; firstSeen: string; lastSeen: string }[] };
    expect(doc.asns).toEqual([{ asn: 3303, firstSeen: '2026-12-01T10:00:00.000Z', lastSeen: NOW }]);
  });

  it('rememberNetwork drops entries older than 90 days', async () => {
    db.seed(`${KnownNetworksCollection}/u1`, {
      asns: [
        { asn: 1111, firstSeen: '2026-01-01T00:00:00.000Z', lastSeen: '2026-09-14T09:59:59.999Z' }, // 91 days
        { asn: 2222, firstSeen: '2026-01-01T00:00:00.000Z', lastSeen: '2026-10-01T00:00:00.000Z' },
      ],
      devices: [{ device: 'old|windows|web', firstSeen: '2026-01-01T00:00:00.000Z', lastSeen: '2026-08-01T00:00:00.000Z' }],
      countries: [],
    });
    await rememberNetwork('u1', 3303, 'chrome|macos|web', NOW, 'CH');
    const doc = db.dump(`${KnownNetworksCollection}/u1`) as Record<string, { lastSeen: string }[]>;
    expect(doc['asns'].map((e) => (e as unknown as { asn: number }).asn)).toEqual([2222, 3303]);
    expect(doc['devices'].map((e) => (e as unknown as { device: string }).device)).toEqual(['chrome|macos|web']);
    expect(doc['countries'].map((e) => (e as unknown as { country: string }).country)).toEqual(['CH']);
    expect(await loadKnownNetworks('u1')).toEqual({ asns: [2222, 3303], devices: ['chrome|macos|web'] });
  });

  it('ignores an unknown ASN (0) and an empty device', async () => {
    await rememberNetwork('u1', 0, '', NOW);
    expect(await loadKnownNetworks('u1')).toEqual({ asns: [], devices: [] });
  });
});

describe('permits', () => {
  const path = `${KnownNetworksCollection}/u1`;
  const permits = () => db.dump(path)?.['permits'];

  it('allowCountryOnce allows a country for 24 hours, also for a user without a record, and keeps the networks', async () => {
    await allowCountryOnce('u1', 'BR', new Date(NOW));
    expect(await permitsOf('u1', NOW)).toEqual([{ country: 'BR', until: '2026-12-15T10:00:00.000Z' }]);
    await rememberNetwork('u2', 3303, 'chrome|macos|web', NOW, 'CH');
    const before = db.dump(`${KnownNetworksCollection}/u2`);
    await allowCountryOnce('u2', 'BR', new Date(NOW));
    expect(db.dump(`${KnownNetworksCollection}/u2`)).toEqual({ ...before, permits: [{ country: 'BR', until: '2026-12-15T10:00:00.000Z' }] });
  });

  it('a permit renews updatedAt, so that the retention job does not delete it with an old record', async () => {
    const old = { country: 'CH', firstSeen: '2026-09-01T10:00:00.000Z', lastSeen: '2026-09-01T10:00:00.000Z' };
    db.seed(path, { asns: [], devices: [], countries: [old], updatedAt: old.lastSeen });
    await allowCountryOnce('u1', 'BR', new Date(NOW));
    expect(db.dump(path)).toMatchObject({ updatedAt: NOW, countries: [] });
  });

  it('a second permit for the country replaces the first, one for another country stands beside it', async () => {
    await allowCountryOnce('u1', 'BR', new Date(NOW));
    await allowCountryOnce('u1', 'US', new Date(NOW));
    await allowCountryOnce('u1', 'BR', new Date('2026-12-14T12:00:00.000Z'));
    expect(permits()).toEqual([{ country: 'US', until: '2026-12-15T10:00:00.000Z' }, { country: 'BR', until: '2026-12-15T12:00:00.000Z' }]);
  });

  it('rememberNetwork keeps the permits that still run and drops the expired ones', async () => {
    const running = { country: 'BR', until: '2026-12-14T10:00:00.001Z' };
    db.seed(path, { asns: [], devices: [], countries: [], permits: [running, { country: 'US', until: NOW }] });
    expect(await permitsOf('u1', NOW)).toEqual([running]);
    await rememberNetwork('u1', 3303, '', NOW, 'BR');
    expect(permits()).toEqual([running]);
    await rememberNetwork('u1', 3303, '', '2026-12-14T11:00:00.000Z', 'BR');
    expect(db.dump(path)).not.toHaveProperty('permits');
  });

  it('a user without a record has none', async () => {
    expect(await permitsOf('u1', NOW)).toEqual([]);
  });
});
