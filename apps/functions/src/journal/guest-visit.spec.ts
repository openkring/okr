import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Firestore, Timestamp } from 'firebase-admin/firestore';

// the file of a clip, as `view` asks the private bucket for it
const clip = vi.hoisted(() => ({ file: 'there' as 'there' | 'missing' | 'unreachable' }));
vi.mock('../_storage/private-bucket', () => ({
  privateBucket: () => ({
    file: () => ({
      exists: async () => {
        if (clip.file === 'unreachable') throw new Error('unavailable');
        return [clip.file === 'there'];
      },
      getSignedUrl: async () => ['https://signed.example/clip'],
    }),
  }),
}));

const h = vi.hoisted(() => {
  type Doc = Record<string, unknown>;
  type Filter = { field: string; op: string; value: unknown };
  const store = new Map<string, Doc>();
  const writes: { op: string; path: string; data: Doc }[] = [];
  const queries: { path: string; filters: Filter[] }[] = [];
  const logs: unknown[][] = [];
  const state: { fail?: Error; failBatch?: Error; released: string[] } = { released: [] };
  const batches: number[] = [];
  const passes = (doc: Doc, { field, op, value }: Filter) => (op === '==' ? doc[field] === value : op === '>' && String(doc[field]) > String(value));
  const snap = (path: string) => ({ id: path.split('/').pop() as string, exists: store.has(path), data: () => store.get(path) });
  const ref = (path: string) => ({ path, get: async () => snap(path) });
  const batch = () => {
    const paths: string[] = [];
    return {
      delete: (r: { path: string }) => { paths.push(r.path); },
      commit: async () => {
        if (state.failBatch) throw state.failBatch;
        if (paths.length > 500) throw new Error('batch too large');
        batches.push(paths.length);
        for (const p of paths) store.delete(p);
      },
    };
  };
  const collection = (path: string, filters: Filter[] = []): unknown => ({
    doc: (id: string) => ref(`${path}/${id}`),
    where: (field: string, op: string, value: unknown) => collection(path, [...filters, { field, op, value }]),
    get: async () => {
      queries.push({ path, filters });
      const docs = [...store.keys()].filter((p) => p.startsWith(`${path}/`) && !p.slice(path.length + 1).includes('/'));
      return { docs: docs.filter((p) => filters.every((f) => passes(store.get(p) as Doc, f))).map((p) => ({ ...snap(p), ref: ref(p) })) };
    },
  });
  const db = {
    collection: (path: string) => collection(path),
    doc: ref,
    batch,
    getAll: async (...refs: { path: string }[]) => refs.map((r) => snap(r.path)),
    runTransaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      if (state.fail) throw state.fail;
      const pending: typeof writes = [];
      const write = (op: string) => (r: { path: string }, data: Doc) => { pending.push({ op, path: r.path, data }); };
      const result = await fn({
        get: async (r: { get: () => Promise<unknown> }) => {
          if (pending.length > 0) throw new Error('read after write');
          return r.get();
        },
        create: write('create'), set: write('set'), update: write('update'),
      });
      for (const w of pending) {
        writes.push(w);
        store.set(w.path, w.op === 'update' ? { ...store.get(w.path), ...w.data } : w.data);
      }
      return result;
    },
  };
  const log = (...args: unknown[]) => { logs.push(args); };
  return { store, writes, queries, logs, batches, state, db, logger: { debug: log, info: log, log, warn: log, error: log } };
});

vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => h.db,
}));
vi.mock('firebase-functions/v2', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-functions/v2')>()),
  logger: h.logger,
}));
// the callers of `manageJournalGuest` around the history deletion
vi.mock('./journal-auth', () => ({ requireJournalAuthor: async () => ({ uid: 'u1', personKey: 'bruno', tenantId: 't1', journalKey: 'j1' }) }));
vi.mock('../calendar/deliver', () => ({ tenantLinks: async () => ({ appUrl: 'https://app.example' }) }));
vi.mock('./guest-invite', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./guest-invite')>()),
  releaseGuestPerson: async (_db: unknown, _journalKey: string, personKey: string) => { h.state.released.push(personKey); return true; },
}));

import { journalGuest, manageJournalGuest } from './guest';
import { deleteGuestHistory, recordVisit, reportVisit } from './guest-visit';
import { VisitInput } from './guest-visit.logic';

const NOW = '2027-01-10T10:00:00.000Z';
const IP = '203.0.113.5';
const CODE = '0123456789abcdef0123456789abcdef';
const OTHER_CODE = 'fedcba9876543210fedcba9876543210';
const DEVICE_ID = '3f2b8c1e-5d4a-4c6b-9e7f-0a1b2c3d4e5f';
const LINKS = 'journals/j1/private/guestLinks';
const VISITS = 'journals/j1/guest-visits';
const STATS = 'journals/j1/guest-stats/anna';
const db = h.db as unknown as Firestore;
const input = (extra: Partial<VisitInput> = {}): VisitInput => ({ now: NOW, personKey: 'anna', ip: IP, deviceId: DEVICE_ID, os: 'iOS', browser: 'Safari', ...extra });
const link = (extra: Record<string, unknown> = {}) => ({ personKey: 'anna', linkCode: CODE, createdAt: '2026-12-01T00:00:00.000Z', ...extra });
const visitDoc = (extra: Record<string, unknown> = {}) =>
  ({ personKey: 'anna', startedAt: '2027-01-10T09:50:00.000Z', lastAt: '2027-01-10T09:50:00.000Z', ip: IP, deviceId: DEVICE_ID, os: 'iOS', browser: 'Safari', footprintKeys: [], ...extra });
const visitPaths = () => [...h.store.keys()].filter((p) => p.startsWith(`${VISITS}/`));

beforeEach(() => {
  h.store.clear();
  h.writes.length = 0;
  h.queries.length = 0;
  h.logs.length = 0;
  h.state.fail = undefined;
  h.state.failBatch = undefined;
  h.state.released.length = 0;
  h.batches.length = 0;
  h.store.set('journals/j1', { title: 'Antarktis', authorKeys: ['bruno'], tenants: ['t1'], authors: [], guests: [{ person: { key: 'anna', name1: 'Anna', name2: 'Muster' } }] });
  h.store.set(LINKS, { links: [link()] });
  h.store.set('journals/j1/footprints/f1', { publishState: 'published', title: 'Eis' });
  h.store.set('journals/j1/footprints/f2', { publishState: 'draft', title: 'Entwurf' });
});

describe('recordVisit', () => {
  it('creates the visit with its expiry and the totals', async () => {
    await recordVisit(db, 'j1', CODE, input({ footprintKey: 'f1' }));
    expect(visitPaths()).toHaveLength(1);
    expect(h.store.get(visitPaths()[0])).toEqual({
      ...visitDoc({ startedAt: NOW, lastAt: NOW, footprintKeys: ['f1'] }), expireAt: Timestamp.fromDate(new Date('2027-04-10T10:00:00.000Z')),
    });
    expect(h.store.get(STATS)).toEqual({ personKey: 'anna', firstAt: NOW, lastAt: NOW, visits: 1, footprints: { f1: 1 } });
  });

  it('continues a visit with lastAt and footprintKeys only, so a place stored meanwhile stays', async () => {
    const place = { city: 'Zürich', country: 'CH' };
    h.store.set(`${VISITS}/v1`, visitDoc({ place }));
    h.store.set(STATS, { personKey: 'anna', firstAt: '2027-01-01T00:00:00.000Z', lastAt: '2027-01-10T09:50:00.000Z', visits: 4, footprints: { f1: 2 } });
    await recordVisit(db, 'j1', CODE, input({ footprintKey: 'f1' }));
    expect(h.writes.filter((w) => w.path.startsWith(VISITS))).toEqual([{ op: 'update', path: `${VISITS}/v1`, data: { lastAt: NOW, footprintKeys: ['f1'] } }]);
    expect(h.store.get(`${VISITS}/v1`)).toMatchObject({ place });
    expect(h.store.get(STATS)).toEqual({ personKey: 'anna', firstAt: '2027-01-01T00:00:00.000Z', lastAt: NOW, visits: 4, footprints: { f1: 3 } });
  });

  it('reads the visits with one range on lastAt, which needs no composite index', async () => {
    await recordVisit(db, 'j1', CODE, input());
    expect(h.queries).toEqual([{ path: VISITS, filters: [{ field: 'lastAt', op: '>', value: '2027-01-10T09:00:00.000Z' }] }]);
  });

  it.each([
    ['revoked', [link({ revokedAt: '2027-01-10T09:59:00.000Z' })]],
    ['expired', [link({ expiresAt: '2027-01-10T09:59:00.000Z' })]],
    ['gone', [link({ linkCode: OTHER_CODE })]],
  ])('writes nothing when the link is %s', async (_state, links) => {
    h.store.set(LINKS, { links });
    await recordVisit(db, 'j1', CODE, input());
    expect(h.writes).toEqual([]);
  });

  it('writes nothing beyond the hourly limit', async () => {
    for (let i = 0; i < 30; i++) h.store.set(`${VISITS}/v${i}`, visitDoc({ deviceId: `x${i}` }));
    await recordVisit(db, 'j1', CODE, input());
    expect(h.writes).toEqual([]);
  });
});

describe('reportVisit', () => {
  it('records a guest, but not an author with a link of their own', async () => {
    await reportVisit(db, 'j1', CODE, ['bruno', 'anna'], input());
    expect(h.writes).toEqual([]);
    await reportVisit(db, 'j1', CODE, ['bruno'], input());
    expect(visitPaths()).toHaveLength(1);
  });

  it('swallows a failure and logs its code only', async () => {
    h.state.fail = Object.assign(new Error(`7 PERMISSION_DENIED: ${IP}`), { code: 7 });
    await expect(reportVisit(db, 'j1', CODE, ['bruno'], input())).resolves.toEqual({ new: [], changed: [] });
    expect(h.logs).toHaveLength(1);
    expect(JSON.stringify(h.logs)).toContain('7');
    expect(JSON.stringify(h.logs)).not.toContain(IP);
    expect(JSON.stringify(h.logs)).not.toContain('PERMISSION_DENIED');
  });
});

describe('badges', () => {
  const A = `1${'a'.repeat(15)}`;
  const B = `1${'b'.repeat(15)}`;
  const NONE = { new: [], changed: [] };
  const badges = { seen: { f1: A }, baseline: { f1: B }, seenAt: '2027-01-10T09:50:00.000Z' };
  const totals = { personKey: 'anna', firstAt: '2027-01-01T00:00:00.000Z', lastAt: '2027-01-10T09:50:00.000Z', visits: 4, footprints: {} };

  it('an open keeps seen and baseline and renews the running visit', async () => {
    h.store.set(STATS, { ...totals, ...badges });
    expect(await recordVisit(db, 'j1', CODE, input({ footprintKey: 'f1' }))).toEqual(NONE);
    expect(h.store.get(STATS)).toMatchObject({ seen: { f1: A }, baseline: { f1: B }, seenAt: NOW, footprints: { f1: 1 } });
  });

  it('stores the marks with the visit and answers what is new or changed', async () => {
    h.store.set(STATS, { ...totals, seen: { f1: A }, seenAt: '2027-01-09T10:00:00.000Z' });
    expect(await recordVisit(db, 'j1', CODE, input({ marks: { f1: B, f3: A } }))).toEqual({ new: ['f3'], changed: ['f1'] });
    expect(h.store.get(STATS)).toMatchObject({ visits: 5, seen: { f1: B, f3: A }, baseline: { f1: A }, seenAt: NOW });
    expect(visitPaths()).toHaveLength(1);
    expect(h.store.get(visitPaths()[0])).not.toHaveProperty('marks');
  });

  it('writes and answers the badges beyond the hourly limit, and nothing else', async () => {
    for (let i = 0; i < 30; i++) h.store.set(`${VISITS}/v${i}`, visitDoc({ deviceId: `x${i}` }));
    h.store.set(STATS, { ...totals, ...badges });
    expect(await recordVisit(db, 'j1', CODE, input({ marks: { f1: A } }))).toEqual({ new: [], changed: ['f1'] });
    expect(h.writes.map((w) => w.path)).toEqual([STATS]);
    expect(h.store.get(STATS)).toEqual({ ...totals, ...badges, seenAt: NOW });
  });

  it('writes the badges beyond the hourly limit also without totals', async () => {
    for (let i = 0; i < 30; i++) h.store.set(`${VISITS}/v${i}`, visitDoc({ deviceId: `x${i}` }));
    await recordVisit(db, 'j1', CODE, input({ marks: { f1: A } }));
    expect(h.store.get(STATS)).toEqual({ personKey: 'anna', seen: { f1: A }, seenAt: NOW });
  });

  it.each<[string, Record<string, unknown> | undefined]>([
    ['its last visit is long over', { ...totals, ...badges, seenAt: '2027-01-10T08:00:00.000Z' }],
    ['it has totals only', totals],
    ['nothing is stored', undefined],
    ['the time is the same', { ...totals, ...badges, seenAt: NOW }],
  ])('an open beyond the hourly limit writes nothing when %s', async (_name, stats) => {
    for (let i = 0; i < 30; i++) h.store.set(`${VISITS}/v${i}`, visitDoc({ deviceId: `x${i}` }));
    if (stats) h.store.set(STATS, stats);
    expect(await recordVisit(db, 'j1', CODE, input({ footprintKey: 'f1' }))).toEqual(NONE);
    expect(h.writes).toEqual([]);
  });

  it('answers empty lists for a revoked link and for an author', async () => {
    h.store.set(STATS, { ...totals, ...badges });
    h.store.set(LINKS, { links: [link({ revokedAt: '2027-01-10T09:59:00.000Z' })] });
    expect(await recordVisit(db, 'j1', CODE, input({ marks: { f1: A } }))).toEqual(NONE);
    h.store.set(LINKS, { links: [link()] });
    expect(await reportVisit(db, 'j1', CODE, ['anna'], input({ marks: { f1: A } }))).toEqual(NONE);
    expect(h.writes).toEqual([]);
  });

  it('gives a second device within 30 minutes the same badges', async () => {
    h.store.set(STATS, { ...totals, seen: { f1: A }, seenAt: '2027-01-09T10:00:00.000Z' });
    const phone = await recordVisit(db, 'j1', CODE, input({ marks: { f1: B, f3: A } }));
    const tablet = await recordVisit(db, 'j1', CODE, input({ now: '2027-01-10T10:20:00.000Z', deviceId: 'tablet', marks: { f1: B, f3: A } }));
    expect(tablet).toEqual(phone);
  });

  it('leaves nothing behind when the history is deleted', async () => {
    await recordVisit(db, 'j1', CODE, input({ marks: { f1: A } }));
    h.store.set(LINKS, { links: [link({ revokedAt: NOW })] });
    await deleteGuestHistory(db, 'j1', 'anna');
    expect(h.store.has(STATS)).toBe(false);
  });
});

describe('journalGuest', () => {
  const call = (data: Record<string, unknown>, rawRequest: unknown = { headers: { 'x-forwarded-for': `198.51.100.99, ${IP}` } }) =>
    journalGuest.run({ app: {}, rawRequest, data: { journalKey: 'j1', code: CODE, deviceId: DEVICE_ID, os: 'iOS', browser: 'Safari', ...data } } as never);

  it('visit and open record the guest with the address the caller cannot forge', async () => {
    expect(await call({ action: 'visit' })).toEqual({ ok: true, changes: { new: [], changed: [] } });
    expect(await call({ action: 'open', footprintKey: 'f1' })).toEqual({ ok: true });
    expect(visitPaths()).toHaveLength(1);
    expect(h.store.get(visitPaths()[0])).toMatchObject({ personKey: 'anna', ip: IP, deviceId: DEVICE_ID, os: 'iOS', browser: 'Safari', footprintKeys: ['f1'] });
    expect(h.store.get(STATS)).toMatchObject({ visits: 1, footprints: { f1: 1 } });
    expect(JSON.stringify(h.logs)).not.toContain(IP);
  });

  it('an unknown address is stored empty', async () => {
    await call({ action: 'visit' }, { headers: {} });
    expect(h.store.get(visitPaths()[0])).toMatchObject({ ip: '' });
  });

  it('open is refused for a footprint that is not published', async () => {
    await expect(call({ action: 'open', footprintKey: 'f2' })).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(h.writes).toEqual([]);
  });

  it('answers ok when recording fails, and for an author without recording', async () => {
    h.state.fail = new Error(IP);
    expect(await call({ action: 'visit' })).toEqual({ ok: true, changes: { new: [], changed: [] } });
    h.state.fail = undefined;
    h.store.set('journals/j1', { ...h.store.get('journals/j1'), authorKeys: ['bruno', 'anna'] });
    expect(await call({ action: 'visit' })).toEqual({ ok: true, changes: { new: [], changed: [] } });
    expect(h.writes).toEqual([]);
  });

  it('view gives each footprint a mark, and visit answers from the marks sent back', async () => {
    const view = async () => (await call({ action: 'view' }) as { footprints: { key: string; mark: string }[] }).footprints;
    const [first] = await view();
    expect(first.mark).toMatch(/^[a-f0-9]{16}$/);
    await call({ action: 'visit', marks: { f1: first.mark } });
    h.store.set(STATS, { ...h.store.get(STATS), seenAt: '2026-01-01T00:00:00.000Z' });
    h.store.set('journals/j1/footprints/f1', { publishState: 'published', title: 'Mehr Eis' });
    const [changed] = await view();
    expect(await call({ action: 'visit', marks: { f1: changed.mark } })).toEqual({ ok: true, changes: { new: [], changed: ['f1'] } });
  });

  it('the mark of a clip changes when its file arrives, not when the check for it fails', async () => {
    h.store.set('journals/j1/footprints/f1', { publishState: 'published', title: 'Eis', sections: ['s1'] });
    h.store.set('journals/j1/sections/s1', { footprintKey: 'f1', type: 'video', title: 'Film', properties: { clips: [{ label: 'v1' }] } });
    h.store.set('journals/j1/images/v1', { videoPath: 'tenant/t1/journal/j1/v1-video.mp4' });
    const mark = async (file: typeof clip.file) => {
      clip.file = file;
      return (await call({ action: 'view' }) as { footprints: { mark: string }[] }).footprints[0].mark;
    };
    const there = await mark('there');
    expect(await mark('missing')).not.toBe(there);
    expect(await mark('unreachable')).toBe(there);
  });

  it('view records neither a visit nor totals', async () => {
    expect(await call({ action: 'view' })).toMatchObject({ footprints: [{ key: 'f1' }] });
    expect(h.writes).toEqual([]);
  });
});

describe('deleteGuestHistory', () => {
  const revoked = link({ revokedAt: '2027-01-10T09:59:00.000Z' });
  beforeEach(() => {
    h.store.set(LINKS, { links: [revoked, link({ personKey: 'ben', linkCode: OTHER_CODE })] });
    h.store.set(`${VISITS}/v1`, visitDoc());
    h.store.set(`${VISITS}/v2`, visitDoc({ personKey: 'ben' }));
    h.store.set(STATS, { personKey: 'anna', visits: 1 });
    h.store.set('journals/j1/guest-stats/ben', { personKey: 'ben', visits: 1 });
  });

  it('deletes the visits and totals of the guest only', async () => {
    expect(await deleteGuestHistory(db, 'j1', 'anna')).toBe(true);
    expect(visitPaths()).toEqual([`${VISITS}/v2`]);
    expect(h.store.has(STATS)).toBe(false);
    expect(h.store.has('journals/j1/guest-stats/ben')).toBe(true);
    expect(h.queries).toEqual([{ path: VISITS, filters: [{ field: 'personKey', op: '==', value: 'anna' }] }]);
  });

  it('deletes nothing while the guest has a live link', async () => {
    h.store.set(LINKS, { links: [revoked, link({ linkCode: OTHER_CODE })] });
    expect(await deleteGuestHistory(db, 'j1', 'anna')).toBe(false);
    expect(visitPaths()).toHaveLength(2);
    expect(h.store.has(STATS)).toBe(true);
  });

  it('deletes 450 visits in batches of at most 400, and may run again', async () => {
    for (let i = 0; i < 450; i++) h.store.set(`${VISITS}/x${i}`, visitDoc());
    expect(await deleteGuestHistory(db, 'j1', 'anna')).toBe(true);
    expect(visitPaths()).toEqual([`${VISITS}/v2`]);
    expect(h.batches.every((size) => size <= 400)).toBe(true);
    expect(await deleteGuestHistory(db, 'j1', 'anna')).toBe(true);
  });
});

describe('manageJournalGuest release', () => {
  const release = () => manageJournalGuest.run({ app: {}, auth: { uid: 'u1' }, data: { journalKey: 'j1', personKey: 'anna', action: 'release' } } as never);
  beforeEach(() => {
    h.store.set(LINKS, { links: [link({ revokedAt: '2027-01-10T09:59:00.000Z' })] });
    h.store.set(`${VISITS}/v1`, visitDoc());
  });

  it('deletes the history and then releases the person', async () => {
    expect(await release()).toEqual({});
    expect(visitPaths()).toEqual([]);
    expect(h.state.released).toEqual(['anna']);
  });

  it('fails when the history cannot be deleted, so the app can call it again', async () => {
    h.state.failBatch = new Error('unavailable');
    await expect(release()).rejects.toThrow();
    expect(h.state.released).toEqual([]);
    expect(visitPaths()).toHaveLength(1);
  });
});
