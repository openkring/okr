import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KnownNetworksCollection, SecurityActivityCollection, SecurityCountersCollection, SecurityEventCollection } from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import { FakeFirestore } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => dbRef.current }));
vi.mock('firebase-functions/v2', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const store = vi.hoisted(() => ({ files: [] as { name: string; metadata: { timeCreated?: string } }[], deleted: [] as string[], failing: '', list: undefined as unknown }));
vi.mock('../_storage/private-bucket', () => ({
  privateBucket: () => ({
    getFiles: async (opts: { prefix: string; maxResults: number }) => {
      store.list = opts;
      return [store.files.filter((f) => f.name.startsWith(opts.prefix)).slice(0, opts.maxResults).map((f) => ({
        ...f, delete: async () => { if (f.name === store.failing) throw Object.assign(new Error(f.name), { code: 503 }); store.deleted.push(f.name); },
      }))];
    },
  }),
}));

import { MAX_READS_PER_RUN, MAX_REPORTS_PER_RUN, MAX_WRITES_PER_RUN, runSecurityRetention, watermarkIdOf } from './retention';

const NOW = '2026-12-14T03:00:00.000Z';
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number): string => new Date(Date.parse(NOW) - days * DAY).toISOString();

let db: FakeFirestore;
beforeEach(() => { db = new FakeFirestore(); dbRef.current = db; Object.assign(store, { files: [], deleted: [], failing: '', list: undefined }); });

const activity = (at: string, hold = false) => ({ at, type: 'signIn', ip: '1.2.3.4', userAgent: 'UA', hold, tenants: ['scs'] });
const storeAgo = (days: number): string => zurichStoreDateTime(new Date(Date.parse(NOW) - days * DAY));
const event = (createdAt: string, legalHold = false) => ({ createdAt, type: 'loginFailedBurst', ip: '1.2.3.4', userAgent: 'UA', legalHold, tenants: ['scs'] });

describe('runSecurityRetention', () => {
  it('clears ip after 90 days', async () => {
    db.seed(`${SecurityActivityCollection}/old`, activity(ago(91)));
    db.seed(`${SecurityActivityCollection}/new`, activity(ago(89)));
    db.seed(`${SecurityEventCollection}/old`, event(storeAgo(100)));
    db.seed(`${SecurityEventCollection}/new`, event(storeAgo(10)));
    db.seed(`${SecurityEventCollection}/old/history/000001`, { at: ago(100), hash: 'h' });
    await runSecurityRetention(NOW);
    expect(db.dump(`${SecurityActivityCollection}/old`)).toMatchObject({ ip: '', userAgent: '', type: 'signIn' });
    expect(db.dump(`${SecurityActivityCollection}/new`)).toMatchObject({ ip: '1.2.3.4', userAgent: 'UA' });
    expect(db.dump(`${SecurityEventCollection}/old`)).toMatchObject({ ip: '', userAgent: '' });
    expect(db.dump(`${SecurityEventCollection}/new`)).toMatchObject({ ip: '1.2.3.4' });
    expect(db.dump(`${SecurityEventCollection}/old/history/000001`)).toEqual({ at: ago(100), hash: 'h' });
  });

  it('keeps ip under legal hold', async () => {
    db.seed(`${SecurityActivityCollection}/a`, activity(ago(200), true));
    db.seed(`${SecurityEventCollection}/e`, event(storeAgo(200), true));
    await runSecurityRetention(NOW);
    expect(db.dump(`${SecurityActivityCollection}/a`)).toMatchObject({ ip: '1.2.3.4', userAgent: 'UA' });
    expect(db.dump(`${SecurityEventCollection}/e`)).toMatchObject({ ip: '1.2.3.4', userAgent: 'UA' });
  });

  it('deletes after 1 year with the history', async () => {
    db.seed(`${SecurityActivityCollection}/a`, activity(ago(366)));
    db.seed(`${SecurityEventCollection}/e`, event(storeAgo(400)));
    for (let i = 1; i <= 450; i++) db.seed(`${SecurityEventCollection}/e/history/${String(i).padStart(6, '0')}`, { at: ago(400) });
    db.seed(`${SecurityEventCollection}/young`, event(storeAgo(364)));
    await runSecurityRetention(NOW);
    expect(db.ids(SecurityActivityCollection)).toEqual([]);
    expect(db.ids(SecurityEventCollection)).toEqual(['young']);
    expect(db.ids(`${SecurityEventCollection}/e/history`)).toEqual([]);
    expect(Math.max(...db.batchSizes)).toBeLessThanOrEqual(400);
  });

  it('keeps a held event after 1 year', async () => {
    db.seed(`${SecurityEventCollection}/e`, event(storeAgo(500), true));
    db.seed(`${SecurityEventCollection}/e/history/000001`, { at: ago(500) });
    db.seed(`${SecurityActivityCollection}/a`, activity(ago(500), true));
    await runSecurityRetention(NOW);
    expect(db.ids(SecurityEventCollection)).toEqual(['e']);
    expect(db.ids(`${SecurityEventCollection}/e/history`)).toEqual(['000001']);
    expect(db.ids(SecurityActivityCollection)).toEqual(['a']);
  });

  it('idempotent second run writes nothing', async () => {
    db.seed(`${SecurityActivityCollection}/a`, activity(ago(120)));
    db.seed(`${SecurityEventCollection}/e`, event(storeAgo(120)));
    db.seed(`${SecurityActivityCollection}/h`, activity(ago(120), true));
    await runSecurityRetention(NOW);
    const writes = db.batchSizes.length;
    await runSecurityRetention(NOW);
    expect(db.batchSizes.length).toBe(writes);
  });

  it('pages through a backlog larger than one chunk', async () => {
    for (let i = 0; i < 950; i++) db.seed(`${SecurityActivityCollection}/a${String(i).padStart(4, '0')}`, activity(ago(100 + (i % 7))));
    await runSecurityRetention(NOW);
    expect(db.children(SecurityActivityCollection).every(([, s]) => s.data['ip'] === '')).toBe(true);
    expect(Math.max(...db.batchSizes)).toBeLessThanOrEqual(400);
  });

  it('held docs beyond one page do not starve a newer clearable doc', async () => {
    for (let i = 0; i < 900; i++) db.seed(`${SecurityActivityCollection}/h${String(i).padStart(4, '0')}`, activity(ago(300), true));
    db.seed(`${SecurityActivityCollection}/z`, activity(ago(100)));
    await runSecurityRetention(NOW);
    expect(db.dump(`${SecurityActivityCollection}/z`)).toMatchObject({ ip: '', userAgent: '' });
    expect(MAX_READS_PER_RUN).toBeGreaterThan(900);
  });

  it('a cleared band of 1000 docs does not stop a newly aged doc (watermark)', async () => {
    for (let i = 0; i < 1000; i++) db.seed(`${SecurityActivityCollection}/c${String(i).padStart(4, '0')}`, activity(ago(100 + (i % 200))));
    db.seed(`${SecurityActivityCollection}/fresh`, activity(ago(89)));
    await runSecurityRetention(NOW);
    expect(db.dump(`${SecurityActivityCollection}/fresh`)).toMatchObject({ ip: '1.2.3.4' });
    // two days later: `fresh` is 91 days old; a read cap far below the cleared band still reaches it
    const later = new Date(Date.parse(NOW) + 2 * DAY).toISOString();
    await runSecurityRetention(later, { reads: 50, writes: MAX_WRITES_PER_RUN });
    expect(db.dump(`${SecurityActivityCollection}/fresh`)).toMatchObject({ ip: '', userAgent: '' });
  });

  it('advances the watermark to the cutoff, or to the last processed doc when capped', async () => {
    for (let i = 0; i < 100; i++) db.seed(`${SecurityActivityCollection}/a${String(i).padStart(3, '0')}`, activity(ago(200 - i)));
    db.seed(`${SecurityEventCollection}/e`, event(storeAgo(120)));
    const mark = (c: string) => db.dump(`${SecurityCountersCollection}/${watermarkIdOf(c)}`) as { cutoff: string } | undefined;
    await runSecurityRetention(NOW, { reads: 50, writes: MAX_WRITES_PER_RUN });
    expect(mark(SecurityActivityCollection)?.cutoff).toBe(ago(200 - 49));
    expect(db.dump(`${SecurityActivityCollection}/a049`)).toMatchObject({ ip: '' });
    expect(db.dump(`${SecurityActivityCollection}/a050`)).toMatchObject({ ip: '1.2.3.4' });
    await runSecurityRetention(NOW);
    expect(mark(SecurityActivityCollection)?.cutoff).toBe(ago(90));
    expect(mark(SecurityEventCollection)?.cutoff).toBe(storeAgo(90));
    expect(db.children(SecurityActivityCollection).every(([, s]) => s.data['ip'] === '')).toBe(true);
  });

  it('known-networks older than 90 days are dropped', async () => {
    db.seed(`${KnownNetworksCollection}/stale`, { asns: [], devices: [], countries: [], updatedAt: ago(91) });
    db.seed(`${KnownNetworksCollection}/live`, { asns: [], devices: [], countries: [], updatedAt: ago(5) });
    await runSecurityRetention(NOW);
    expect(db.ids(KnownNetworksCollection)).toEqual(['live']);
  });

  it('deletes forensic reports after 1 year, and nothing else in the bucket', async () => {
    const file = (name: string, timeCreated?: string) => ({ name, metadata: { ...(timeCreated ? { timeCreated } : {}) } });
    store.files = [
      file('security-reports/old1.zip', ago(400)), file('security-reports/old2.zip', ago(366)), file('security-reports/young.zip', ago(364)),
      file('security-reports/undated.zip'), file('tenant/scs/old.pdf', ago(900)),
    ];
    store.failing = 'security-reports/old1.zip'; // one that fails does not stop the others
    await runSecurityRetention(NOW);
    expect(store.deleted).toEqual(['security-reports/old2.zip']);
  });

  it('deletes at most the capped number of reports per run', async () => {
    store.files = Array.from({ length: MAX_REPORTS_PER_RUN + 20 }, (_, i) => ({ name: `security-reports/${String(i).padStart(6, '0')}.zip`, metadata: { timeCreated: ago(400) } }));
    await runSecurityRetention(NOW);
    expect(store.list).toEqual({ prefix: 'security-reports/', autoPaginate: false, maxResults: MAX_REPORTS_PER_RUN });
    expect(store.deleted).toHaveLength(MAX_REPORTS_PER_RUN);
  });
});
