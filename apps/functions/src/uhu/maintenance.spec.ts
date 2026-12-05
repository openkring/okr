import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-admin/firestore', () => ({
  getFirestore: vi.fn(),
  FieldValue: { increment: (operand: number) => ({ methodName: 'FieldValue.increment', operand }) },
}));
vi.mock('firebase-admin/auth', () => ({ getAuth: vi.fn() }));
vi.mock('firebase-functions/params', () => ({ defineSecret: (name: string) => ({ name, value: () => 'tok' }) }));
vi.mock('../srv/push', () => ({ pushToPersons: vi.fn(async () => ({ recipients: 1, sent: 1, failed: 0 })) }));
const bucket = vi.hoisted(() => ({ files: [] as { name: string; timeCreated: string }[], deleted: [] as string[] }));
vi.mock('../_storage/private-bucket', () => ({
  privateBucket: () => ({
    getFiles: async (opts: { prefix: string }) => [bucket.files.filter((f) => f.name.startsWith(opts.prefix)).map((f) => ({
      name: f.name, metadata: { timeCreated: f.timeCreated }, delete: async () => { bucket.deleted.push(f.name); },
    }))],
  }),
}));

import { getFirestore } from 'firebase-admin/firestore';
import { pushToPersons } from '../srv/push';
import { fakeDb, type Store } from '../credit/testing/credit-fake-db';
import { reapUhuOrphanVideos, runUhuMaintenance } from './maintenance';

// 2026-12-10 03:15 Zurich (02:15 UTC)
const NOW = new Date('2026-12-10T02:15:00Z');
const created = (storeDate: string) => `${storeDate}101500`;
const request = (createdDay: string, extra: Record<string, unknown> = {}) => ({
  tenants: ['uhu'], level: '1ls', state: 'requested', createdAt: created(createdDay), helperPersonKey: 'helperP', requesterPersonKey: 'reqP',
  title: 'Chat', helperKey: 'helperP', ...extra,
});
const queued = (helperKey: string, stars: number, queuedAt: string) => ({ helperKey, stars, text: `t${stars}`, month: '2026-12', topicKey: 'x', queuedAt });

describe('runUhuMaintenance', () => {
  let store: Store;
  beforeEach(() => {
    store = {
      'users/h': { tenants: ['p13'], personKey: 'helperP' },
      'uhu-helpers/helperP': { tenants: ['uhu'], personKey: 'helperP', isArchived: false, ratingCount: 1, ratingSum: 4 },
    };
    vi.mocked(getFirestore).mockReturnValue(fakeDb(store));
    vi.mocked(pushToPersons).mockClear();
    bucket.files = [];
    bucket.deleted = [];
  });

  it('reports every counter of the night, the reaped videos included', async () => {
    expect(await runUhuMaintenance(NOW)).toEqual({ reminded: 0, expired: 0, closed: 0, published: 0, discarded: 0, reaped: 0, failed: 0 });
  });

  it('expires a request created 7 days ago', async () => {
    store['uhu-requests/old'] = request('20261203');
    store['uhu-requests/old/private/contact'] = { helperContact: 'x', channel: 'email', label: '' };
    expect(await runUhuMaintenance(NOW)).toMatchObject({ expired: 1 });
    expect(store['uhu-requests/old']['state']).toBe('expired');
    expect(store['uhu-requests/old/private/contact']).toBeDefined(); // the trigger deletes it, not the job
  });

  it('reminds the helper once on day 5 and not on day 4 or 6', async () => {
    store['uhu-requests/d4'] = request('20261206');
    store['uhu-requests/d5'] = request('20261205');
    store['uhu-requests/d6'] = request('20261204');
    await runUhuMaintenance(NOW);
    expect(pushToPersons).toHaveBeenCalledTimes(1);
    expect(vi.mocked(pushToPersons).mock.calls[0][0]).toEqual(['helperP']);
    expect(vi.mocked(pushToPersons).mock.calls[0][1].url).toContain('d5');
    expect(['d4', 'd5', 'd6'].map((k) => store[`uhu-requests/${k}`]['state'])).toEqual(['requested', 'requested', 'requested']);
  });

  it('closes a done request after the close period and leaves terminal states alone', async () => {
    store['uhu-requests/dn'] = request('20261101', { state: 'done', doneAt: '20261101120000' });
    store['uhu-requests/cl'] = request('20261101', { state: 'closed' });
    expect(await runUhuMaintenance(NOW)).toMatchObject({ closed: 1 });
    expect(store['uhu-requests/dn']['state']).toBe('closed');
    expect(store['uhu-requests/cl']['state']).toBe('closed');
  });

  it('keeps a single fresh rating in the queue and the counters unchanged', async () => {
    store['uhu-rating-queue/q1'] = queued('helperP', 5, '20261210');
    await runUhuMaintenance(NOW);
    expect(store['uhu-rating-queue/q1']).toBeDefined();
    expect(Object.keys(store).filter((k) => k.startsWith('uhu-ratings/'))).toHaveLength(0);
    expect(store['uhu-helpers/helperP']).toMatchObject({ ratingCount: 1, ratingSum: 4 });
  });

  it('publishes two queued ratings anonymously, increments once and empties the queue', async () => {
    store['uhu-rating-queue/q1'] = queued('helperP', 5, '20261210');
    store['uhu-rating-queue/q2'] = queued('helperP', 3, '20261210');
    expect(await runUhuMaintenance(NOW)).toMatchObject({ published: 2 });
    const ratings = Object.entries(store).filter(([k]) => k.startsWith('uhu-ratings/')).map(([, v]) => v);
    expect(ratings).toHaveLength(2);
    for (const r of ratings) {
      expect(Object.keys(r).sort()).toEqual(['entryKey', 'helperKey', 'isArchived', 'month', 'stars', 'tenants', 'text', 'topicKey']);
      expect(r['entryKey']).toBe('');
      expect(r['tenants']).toEqual(['uhu']);
    }
    expect(ratings.map((r) => r['stars']).sort()).toEqual([3, 5]);
    expect(store['uhu-helpers/helperP']).toMatchObject({ ratingCount: 3, ratingSum: 12 });
    expect(Object.keys(store).filter((k) => k.startsWith('uhu-rating-queue/'))).toHaveLength(0);
  });

  it('publishes a single rating that waited 14 days', async () => {
    store['uhu-rating-queue/q1'] = queued('helperP', 4, '20261126');
    await runUhuMaintenance(NOW);
    expect(store['uhu-helpers/helperP']).toMatchObject({ ratingCount: 2, ratingSum: 8 });
  });

  it('deletes queue items of an archived or missing helper without publishing', async () => {
    store['uhu-helpers/arch'] = { tenants: ['uhu'], isArchived: true, ratingCount: 0, ratingSum: 0 };
    store['uhu-rating-queue/a1'] = queued('arch', 5, '20261210');
    store['uhu-rating-queue/a2'] = queued('arch', 5, '20261210');
    store['uhu-rating-queue/m1'] = queued('gone', 5, '20261201');
    expect(await runUhuMaintenance(NOW)).toMatchObject({ published: 0, discarded: 3 });
    expect(Object.keys(store).filter((k) => k.startsWith('uhu-rating'))).toHaveLength(0);
    expect(store['uhu-helpers/arch']).toMatchObject({ ratingCount: 0, ratingSum: 0 });
  });

  it('publishes the ratings of a 2LS helper inside the club (final review item 1)', async () => {
    store['uhu-helpers/scs.helperP'] = { tenants: ['scs'], level: '2ls', personKey: 'helperP', isArchived: false, ratingCount: 0, ratingSum: 0 };
    store['uhu-rating-queue/c1'] = { ...queued('scs.helperP', 5, '20261210'), tenants: ['scs'] };
    store['uhu-rating-queue/c2'] = queued('scs.helperP', 2, '20261210'); // an item without tenants: the helper doc decides
    expect(await runUhuMaintenance(NOW)).toMatchObject({ published: 2 });
    const ratings = Object.entries(store).filter(([k]) => k.startsWith('uhu-ratings/')).map(([, v]) => v);
    expect(ratings.map((r) => r['tenants'])).toEqual([['scs'], ['scs']]);
  });

  it('never publishes a rating of a 2LS helper into the shared scope, whatever the queue item says', async () => {
    store['uhu-helpers/scs.helperP'] = { tenants: ['scs'], level: '2ls', personKey: 'helperP', isArchived: false, ratingCount: 0, ratingSum: 0 };
    store['uhu-rating-queue/c1'] = { ...queued('scs.helperP', 5, '20261126'), tenants: ['uhu'] };
    await runUhuMaintenance(NOW);
    const ratings = Object.entries(store).filter(([k]) => k.startsWith('uhu-ratings/')).map(([, v]) => v);
    expect(ratings.map((r) => r['tenants'])).toEqual([['scs']]);
  });
  describe('library entry ratings (phase B)', () => {
    const entryQueued = (entryKey: string, stars: number, queuedAt: string) => ({ entryKey, stars, text: `e${stars}`, month: '2026-12', topicKey: 'calendar', queuedAt });
    const entry = (extra: Record<string, unknown> = {}) => ({ tenants: ['uhu'], state: 'published', isArchived: false, authorPersonKey: 'authP', thanksCount: 0, ratingCount: 1, ratingSum: 5, ...extra });
    const published = () => Object.entries(store).filter(([k]) => k.startsWith('uhu-ratings/')).map(([, v]) => v);

    it('maintenance publishes two entry ratings and moves the counters', async () => {
      store['uhu-library/e1'] = entry();
      store['uhu-rating-queue/q1'] = entryQueued('e1', 4, '20261210');
      store['uhu-rating-queue/q2'] = entryQueued('e1', 2, '20261210');
      expect(await runUhuMaintenance(NOW)).toMatchObject({ published: 2 });
      const ratings = published();
      expect(ratings).toHaveLength(2);
      for (const r of ratings) {
        expect(r).toMatchObject({ tenants: ['uhu'], helperKey: '', entryKey: 'e1', month: '2026-12', topicKey: 'calendar', isArchived: false });
      }
      expect(ratings.map((r) => r['stars']).sort()).toEqual([2, 4]);
      expect(store['uhu-library/e1']).toMatchObject({ ratingCount: 3, ratingSum: 11 });
      expect(store['uhu-helpers/helperP']).toMatchObject({ ratingCount: 1, ratingSum: 4 });
      expect(Object.keys(store).filter((k) => k.startsWith('uhu-rating-queue/'))).toHaveLength(0);
    });

    it('keeps a single fresh entry rating queued, apart from the helper queue', async () => {
      store['uhu-library/e1'] = entry();
      store['uhu-rating-queue/q1'] = entryQueued('e1', 4, '20261210');
      store['uhu-rating-queue/h1'] = queued('helperP', 5, '20261210');
      await runUhuMaintenance(NOW);
      expect(published()).toHaveLength(0);
      expect(store['uhu-rating-queue/q1']).toBeDefined();
      expect(store['uhu-library/e1']).toMatchObject({ ratingCount: 1, ratingSum: 5 });
    });

    it('discards the queue of a hidden, archived or missing entry', async () => {
      store['uhu-library/hid'] = entry({ state: 'hidden' });
      store['uhu-library/arc'] = entry({ isArchived: true });
      store['uhu-rating-queue/a'] = entryQueued('hid', 5, '20261201');
      store['uhu-rating-queue/b'] = entryQueued('arc', 5, '20261201');
      store['uhu-rating-queue/c'] = entryQueued('gone', 5, '20261201');
      expect(await runUhuMaintenance(NOW)).toMatchObject({ published: 0, discarded: 3 });
      expect(store['uhu-library/hid']).toMatchObject({ ratingCount: 1, ratingSum: 5 });
    });

    it('keeps the queue of a withdrawn (draft) entry until it is published again', async () => {
      store['uhu-library/e1'] = entry({ state: 'draft' });
      store['uhu-rating-queue/q1'] = entryQueued('e1', 4, '20261201');
      store['uhu-rating-queue/q2'] = entryQueued('e1', 3, '20261201');
      expect(await runUhuMaintenance(NOW)).toMatchObject({ published: 0, discarded: 0 });
      expect(Object.keys(store).filter((k) => k.startsWith('uhu-rating-queue/'))).toHaveLength(2);
    });
  });

  describe('orphan videos (phase B)', () => {
    const path = (entry: string, n: number) => `uhu/library/${entry}/0f8fad5b-d9cb-469f-a165-7086772895${String(n).padStart(2, '0')}.mp4`;
    const OLD = '2026-12-07T23:00:00Z'; // 51 h before NOW
    const FRESH = '2026-12-09T12:00:00Z'; // 14 h before NOW
    const libEntry = (videoDocumentKey: string, extra: Record<string, unknown> = {}) => ({ tenants: ['uhu'], state: 'published', isArchived: false, authorPersonKey: 'authP', videoDocumentKey, ...extra });

    it('reaps an unreferenced upload older than 48 h', async () => {
      store['uhu-library/e1'] = libEntry(path('e1', 1));
      store['uhu-library/e3'] = libEntry(path('e3', 1), { isArchived: true });
      bucket.files = [
        { name: path('e1', 2), timeCreated: OLD },   // replaced / never saved
        { name: path('e2', 1), timeCreated: OLD },   // entry missing
        { name: path('e3', 1), timeCreated: OLD },   // entry archived
      ];
      expect(await runUhuMaintenance(NOW)).toMatchObject({ reaped: 3, failed: 0 });
      expect(bucket.deleted.sort()).toEqual([path('e1', 2), path('e2', 1), path('e3', 1)].sort());
    });

    it('keeps a fresh upload and the referenced one', async () => {
      store['uhu-library/e1'] = libEntry(path('e1', 1), { state: 'hidden' });
      bucket.files = [
        { name: path('e1', 1), timeCreated: OLD },     // referenced (also by a hidden entry)
        { name: path('e1', 2), timeCreated: FRESH },   // the author may still be saving
        { name: path('e9', 1), timeCreated: FRESH },
        { name: 'uhu/library/stray.mp4', timeCreated: OLD },   // not <key>/<file>: never touched
      ];
      expect(await reapUhuOrphanVideos(NOW)).toBe(0);
      expect(bucket.deleted).toEqual([]);
    });
  });
});
