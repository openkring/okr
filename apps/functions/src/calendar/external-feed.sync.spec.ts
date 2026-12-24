import { describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';

import { NAME_LENGTH } from '@okr/shared-constants';

vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('./deliver', () => ({ notifyPersons: vi.fn(), tenantLinks: vi.fn(), brandOf: vi.fn(), NO_TENANT_LINKS: {} }));

import { ExternalDraft } from './external-feed.logic';
import { FeedFetchError } from './external-feed.fetch';
import {
  CalendarSyncDeps,
  SOURCE_ERROR_PREFIX,
  StoredExternal,
  SyncCalendar,
  MAX_BATCH_BYTES,
  SubscribedCalendarEntry,
  buildExternalCalevent,
  chunkWrites,
  failureRecipients,
  firestoreSyncDeps,
  nextSourceState,
  noticeBody,
  orderSubscribedCalendars,
  planFeedWrites,
  runExternalCalendarSync,
  syncExternalCalendar,
  withoutGoneGroups,
} from './external-feed.sync';

const WINDOW = { from: '20251224', to: '20281224' };

function draft(okey: string, startDate = '20270101', contentHash = `h-${okey}`): ExternalDraft {
  return {
    okey, externalUid: `uid-${okey}`, contentHash, name: `Event ${okey}`, description: '', locations: [], url: '',
    startDate, startTime: '10:00', fullDay: false, durationMinutes: 60, endDate: '', state: 'definitive',
  };
}

function stored(okey: string, opts: Partial<StoredExternal> = {}): StoredExternal {
  return { okey, contentHash: `h-${okey}`, isArchived: false, startDate: '20270101', tenants: ['scs'], ...opts };
}

describe('planFeedWrites', () => {
  it('upserts a new draft', () => {
    expect(planFeedWrites([], [draft('a')], WINDOW)).toEqual({ upserts: [draft('a')], archives: [] });
  });

  it('writes nothing when the content hash is unchanged', () => {
    expect(planFeedWrites([stored('a')], [draft('a')], WINDOW)).toEqual({ upserts: [], archives: [] });
  });

  it('upserts a draft whose hash changed', () => {
    const changed = draft('a', '20270101', 'new');
    expect(planFeedWrites([stored('a')], [changed], WINDOW).upserts).toEqual([changed]);
  });

  it('revives an archived event that is back in the feed, even with the same hash', () => {
    expect(planFeedWrites([stored('a', { isArchived: true })], [draft('a')], WINDOW).upserts).toEqual([draft('a')]);
  });

  it('archives a stored event in the window that the feed no longer has', () => {
    expect(planFeedWrites([stored('a'), stored('b')], [draft('a')], WINDOW)).toEqual({ upserts: [], archives: ['b'] });
  });

  it('counts the window bounds as inside', () => {
    const s = [stored('lo', { startDate: WINDOW.from }), stored('hi', { startDate: WINDOW.to })];
    expect(planFeedWrites(s, [], WINDOW).archives).toEqual(['lo', 'hi']);
  });

  it('leaves a stored event outside the window untouched', () => {
    expect(planFeedWrites([stored('old', { startDate: '20240101' })], [], WINDOW)).toEqual({ upserts: [], archives: [] });
  });

  it('leaves an already archived, absent event untouched', () => {
    expect(planFeedWrites([stored('a', { isArchived: true })], [], WINDOW)).toEqual({ upserts: [], archives: [] });
  });

  it('rewrites an unchanged event whose stored tenants differ from the calendar (F5e)', () => {
    expect(planFeedWrites([stored('a')], [draft('a')], WINDOW, { tenants: ['scs'] }).upserts).toEqual([]);
    expect(planFeedWrites([stored('a')], [draft('a')], WINDOW, { tenants: ['scs', 'p13'] }).upserts).toEqual([draft('a')]);
    expect(planFeedWrites([stored('a', { tenants: undefined })], [draft('a')], WINDOW, { tenants: ['scs'] }).upserts).toEqual([draft('a')]);
  });

  it('archives nothing when archiving is not allowed (incomplete parse), but still upserts', () => {
    const plan = planFeedWrites([stored('a'), stored('b', { contentHash: 'old' })], [draft('b')], WINDOW, { allowArchive: false });
    expect(plan).toEqual({ upserts: [draft('b')], archives: [] });
  });
});

describe('nextSourceState', () => {
  const NOW = '2026-12-24T02:15:00.000Z'; // 03:15 Zurich
  const NOW_STORE = '20261224031500';

  it('a success resets the error fields and stamps the sync time', () => {
    const r = nextSourceState({ sourceState: 'error', sourceError: 'x', sourceFailingSince: '20261201000000' }, { ok: true }, NOW);
    expect(r).toEqual({ patch: { sourceState: 'ok', sourceError: '', sourceFailingSince: '', sourceSyncedAt: NOW_STORE }, notify: false });
  });

  it('a first failure only starts the failure series', () => {
    const r = nextSourceState({ sourceState: 'ok', sourceError: '', sourceFailingSince: '' }, { ok: false, error: 'timeout' }, NOW);
    expect(r).toEqual({ patch: { sourceFailingSince: NOW_STORE }, notify: false });
  });

  it('a first failure of a never synced calendar keeps the state as it is', () => {
    const r = nextSourceState({ sourceState: '', sourceError: '', sourceFailingSince: '' }, { ok: false, error: 'http-error' }, NOW);
    expect(r.patch.sourceState).toBeUndefined();
    expect(r.notify).toBe(false);
  });

  it('a failure within 7 days keeps the series start and does not notify', () => {
    const r = nextSourceState({ sourceState: 'ok', sourceError: '', sourceFailingSince: '20261218031500' }, { ok: false, error: 'timeout' }, NOW);
    expect(r).toEqual({ patch: {}, notify: false });
  });

  it('after 7 days + 1 minute of failures: state error, i18n key, notify once', () => {
    const r = nextSourceState({ sourceState: 'ok', sourceError: '', sourceFailingSince: '20261217031400' }, { ok: false, error: 'not-a-calendar' }, NOW);
    expect(r).toEqual({ patch: { sourceState: 'error', sourceError: `${SOURCE_ERROR_PREFIX}not-a-calendar` }, notify: true });
    expect(SOURCE_ERROR_PREFIX).toBe('@calendar/calevent/feature.external.error.');
  });

  it('does not notify again while the calendar is already in error; a changed code is written', () => {
    const r = nextSourceState({ sourceState: 'error', sourceError: `${SOURCE_ERROR_PREFIX}http-error`, sourceFailingSince: '20261201000000' }, { ok: false, error: 'timeout' }, NOW);
    expect(r).toEqual({ patch: { sourceError: `${SOURCE_ERROR_PREFIX}timeout` }, notify: false });
  });

  it('writes nothing while already in error with the same code (no needless nightly write)', () => {
    const r = nextSourceState({ sourceState: 'error', sourceError: `${SOURCE_ERROR_PREFIX}timeout`, sourceFailingSince: '20261201000000' }, { ok: false, error: 'timeout' }, NOW);
    expect(r).toEqual({ patch: {}, notify: false });
  });
});

describe('buildExternalCalevent', () => {
  it('is a full, read-only calevent of the calendar with the internal content hash', () => {
    const doc = buildExternalCalevent(draft('a'), 'cal1', ['scs']);
    expect(doc).toMatchObject({
      tenants: ['scs'], isArchived: false, type: 'external', calendars: ['cal1'], externalUid: 'uid-a', contentHash: 'h-a',
      name: 'Event a', startDate: '20270101', startTime: '10:00', durationMinutes: 60, state: 'definitive', attendees: [],
    });
    expect(doc).not.toHaveProperty('okey');
    expect(Object.values(doc).some((v) => v === undefined)).toBe(false);
    expect(doc['index']).toContain('n:Event a');
  });
});

// ---------------------------------------------------------------------------------------------------------------

const DB = {} as Firestore;
const NOW = new Date('2026-12-24T02:15:00.000Z');

function calendar(over: Partial<SyncCalendar> = {}): SyncCalendar {
  return {
    okey: 'cal1', tenants: ['scs'], isArchived: false, name: 'Regatten', owner: 'group.g1',
    sourceUrl: 'https://feeds.example.org/…', sourceState: 'ok', sourceError: '', sourceFailingSince: '', ...over,
  };
}

function fakeDeps(over: Partial<CalendarSyncDeps> = {}) {
  const writes: { upserts: { okey: string; data: Record<string, unknown> }[]; archives: string[] }[] = [];
  const patches: Record<string, unknown>[] = [];
  const notified: string[] = [];
  const tenantPatches: { keys: string[]; tenants: string[] }[] = [];
  const deps: CalendarSyncDeps = {
    readCalendar: async () => calendar(),
    readSourceUrl: async () => 'https://feeds.example.org/private/token123/cal.ics',
    fetchFeed: async () => 'BEGIN:VCALENDAR',
    parse: async () => ({ drafts: [draft('a'), draft('b', '20270101', 'new')], skipped: 1, truncated: false, timedOut: false }),
    loadStored: async () => [stored('b'), stored('gone')],
    writeEvents: async (upserts, archives) => { writes.push({ upserts, archives }); },
    patchCalendar: async (_key, patch) => { patches.push(patch); },
    patchEventTenants: async (keys, tenants) => { tenantPatches.push({ keys, tenants }); },
    notifyFailure: async (cal) => { notified.push(cal.okey); },
    listSubscribedCalendars: async () => [],
    sleep: async () => undefined,
    ...over,
  };
  return { deps, writes, patches, notified, tenantPatches };
}

describe('syncExternalCalendar', () => {
  it('writes new and changed events, archives the vanished ones and marks the calendar ok', async () => {
    const { deps, writes, patches } = fakeDeps();
    const r = await syncExternalCalendar(DB, 'cal1', NOW, deps);
    expect(r).toEqual({ written: 2, archived: 1, skipped: 1, truncated: false });
    expect(writes).toHaveLength(1);
    expect(writes[0].upserts.map((u) => u.okey)).toEqual(['a', 'b']);
    expect(writes[0].upserts[0].data).toMatchObject({ tenants: ['scs'], calendars: ['cal1'], type: 'external', contentHash: 'h-a' });
    expect(writes[0].archives).toEqual(['gone']);
    expect(patches).toEqual([{ sourceState: 'ok', sourceError: '', sourceFailingSince: '', sourceSyncedAt: '20261224031500' }]);
  });

  it('a truncated parse upserts but archives nothing, and counts as success', async () => {
    const { deps, writes, patches } = fakeDeps({
      parse: async () => ({ drafts: [draft('a')], skipped: 0, truncated: true, timedOut: false }),
    });
    const r = await syncExternalCalendar(DB, 'cal1', NOW, deps);
    expect(r).toMatchObject({ written: 1, archived: 0, truncated: true });
    expect(r.error).toBeUndefined();
    expect(writes[0].archives).toEqual([]);
    expect(patches[0]).toMatchObject({ sourceState: 'ok' });
  });

  it('a timed-out parse archives nothing and counts as a failure with code timeout', async () => {
    const { deps, writes, patches } = fakeDeps({
      parse: async () => ({ drafts: [], skipped: 0, truncated: true, timedOut: true }),
    });
    const r = await syncExternalCalendar(DB, 'cal1', NOW, deps);
    expect(r).toMatchObject({ written: 0, archived: 0, error: 'timeout' });
    expect(writes.flatMap((w) => w.archives)).toEqual([]);
    expect(patches).toEqual([{ sourceFailingSince: '20261224031500' }]);
  });

  it('a fetch error updates the source state and leaves the events alone', async () => {
    const loadStored = vi.fn(async () => [stored('gone')]);
    const { deps, writes, patches } = fakeDeps({ fetchFeed: async () => { throw new FeedFetchError('blocked-address'); }, loadStored });
    const r = await syncExternalCalendar(DB, 'cal1', NOW, deps);
    expect(r).toEqual({ written: 0, archived: 0, skipped: 0, error: 'blocked-address' });
    expect(writes).toEqual([]);
    expect(loadStored).not.toHaveBeenCalled();
    expect(patches).toEqual([{ sourceFailingSince: '20261224031500' }]);
  });

  it('a write that throws is a failed sync (http-error) and logs the error code with the host only', async () => {
    const { logger } = await import('firebase-functions/v2');
    vi.mocked(logger.warn).mockClear();
    const { deps, patches } = fakeDeps({ writeEvents: async () => { throw Object.assign(new Error('secret detail'), { code: 'resource-exhausted' }); } });
    const r = await syncExternalCalendar(DB, 'cal1', NOW, deps);
    expect(r).toMatchObject({ written: 0, archived: 0, error: 'http-error' });
    expect(patches).toEqual([{ sourceFailingSince: '20261224031500' }]);
    const warned = JSON.stringify(vi.mocked(logger.warn).mock.calls);
    expect(warned).toContain('resource-exhausted');
    expect(warned).toContain('feeds.example.org');
    expect(warned).not.toContain('secret detail');
    expect(warned).not.toContain('token123');
  });

  it('a feed that is not iCalendar is a not-a-calendar failure', async () => {
    const { deps, writes } = fakeDeps({ parse: async () => { throw new Error('bad ics'); } });
    const r = await syncExternalCalendar(DB, 'cal1', NOW, deps);
    expect(r.error).toBe('not-a-calendar');
    expect(writes).toEqual([]);
  });

  it('notifies once the failure series is older than 7 days', async () => {
    const { deps, patches, notified } = fakeDeps({
      readCalendar: async () => calendar({ sourceFailingSince: '20261210000000' }),
      fetchFeed: async () => { throw new FeedFetchError('http-error'); },
    });
    await syncExternalCalendar(DB, 'cal1', NOW, deps);
    expect(patches[0]).toMatchObject({ sourceState: 'error', sourceError: `${SOURCE_ERROR_PREFIX}http-error` });
    expect(notified).toEqual(['cal1']);
  });

  it('does nothing for an archived calendar or one without a source', async () => {
    for (const cal of [calendar({ isArchived: true }), calendar({ sourceUrl: '' }), undefined]) {
      const fetchFeed = vi.fn();
      const { deps, patches } = fakeDeps({ readCalendar: async () => cal, fetchFeed });
      expect(await syncExternalCalendar(DB, 'cal1', NOW, deps)).toEqual({ written: 0, archived: 0, skipped: 0 });
      expect(fetchFeed).not.toHaveBeenCalled();
      expect(patches).toEqual([]);
    }
  });

  it('fetches the full address from the functions-only source doc, never from the calendar (S1)', async () => {
    const fetchFeed = vi.fn(async () => 'BEGIN:VCALENDAR');
    const { deps } = fakeDeps({ fetchFeed });
    await syncExternalCalendar(DB, 'cal1', NOW, deps);
    expect(fetchFeed).toHaveBeenCalledWith('https://feeds.example.org/private/token123/cal.ics');
  });

  it('a missing source doc is a failed sync (invalid-url): no fetch, no writes, error series starts (S1)', async () => {
    const fetchFeed = vi.fn(async () => 'BEGIN:VCALENDAR');
    const { deps, writes, patches } = fakeDeps({ fetchFeed, readSourceUrl: async () => undefined });
    const r = await syncExternalCalendar(DB, 'cal1', NOW, deps);
    expect(r).toEqual({ written: 0, archived: 0, skipped: 0, error: 'invalid-url' });
    expect(fetchFeed).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
    expect(patches).toEqual([{ sourceFailingSince: '20261224031500' }]);
  });

  it('a calendar archived while the feed loaded gets no writes and no state patch (M3)', async () => {
    let reads = 0;
    const { deps, writes, patches } = fakeDeps({ readCalendar: async () => calendar({ isArchived: reads++ > 0 }) });
    const r = await syncExternalCalendar(DB, 'cal1', NOW, deps);
    expect(r).toEqual({ written: 0, archived: 0, skipped: 1 });
    expect(reads).toBe(2);
    expect(writes).toEqual([]);
    expect(patches).toEqual([]);
  });

  it('a calendar archived while the events were written gets its upserts archived again and no state patch (F5a)', async () => {
    let reads = 0;
    const { deps, writes, patches } = fakeDeps({ readCalendar: async () => calendar({ isArchived: reads++ > 1 }) });
    const r = await syncExternalCalendar(DB, 'cal1', NOW, deps);
    expect(reads).toBe(3);
    expect(writes).toHaveLength(2);
    expect(writes[0].upserts.map((u) => u.okey)).toEqual(['a', 'b']);
    expect(writes[1]).toEqual({ upserts: [], archives: ['a', 'b'] });
    expect(patches).toEqual([]);
    expect(r).toEqual({ written: 0, archived: 0, skipped: 1 });
  });

  it('builds the upserts with the tenants of the fresh re-read (F5e)', async () => {
    let reads = 0;
    const { deps, writes } = fakeDeps({ readCalendar: async () => calendar({ tenants: reads++ > 0 ? ['scs', 'p13'] : ['scs'] }) });
    await syncExternalCalendar(DB, 'cal1', NOW, deps);
    expect(writes[0].upserts.map((u) => u.data['tenants'])).toEqual([['scs', 'p13'], ['scs', 'p13']]);
  });

  it('a tenant detached while the events were written: one tenants-only update of the upserts, never a set (F6, F7)', async () => {
    let reads = 0;
    const { deps, writes, patches, tenantPatches } = fakeDeps({ readCalendar: async () => calendar({ tenants: reads++ > 1 ? ['scs'] : ['scs', 'p13'] }) });
    const r = await syncExternalCalendar(DB, 'cal1', NOW, deps);
    expect(reads).toBe(3);
    expect(writes).toHaveLength(1); // no second full write: a set could undo an archive landing in between
    expect(writes[0].upserts.map((u) => u.data['tenants'])).toEqual([['scs', 'p13'], ['scs', 'p13']]);
    expect(tenantPatches).toEqual([{ keys: ['a', 'b'], tenants: ['scs'] }]);
    expect(r).toMatchObject({ written: 2, archived: 1 });
    expect(patches[0]).toMatchObject({ sourceState: 'ok' });
  });

  it('unchanged tenants after the write need no second pass (F6)', async () => {
    const { deps, writes, tenantPatches } = fakeDeps();
    await syncExternalCalendar(DB, 'cal1', NOW, deps);
    expect(writes).toHaveLength(1);
    expect(tenantPatches).toEqual([]);
  });

  it('rewrites a stored event whose tenants differ, even with the same content hash (F5e)', async () => {
    const { deps, writes } = fakeDeps({
      parse: async () => ({ drafts: [draft('a')], skipped: 0, truncated: false, timedOut: false }),
      loadStored: async () => [stored('a', { tenants: ['scs', 'old'] })],
    });
    await syncExternalCalendar(DB, 'cal1', NOW, deps);
    expect(writes[0].upserts.map((u) => [u.okey, u.data['tenants']])).toEqual([['a', ['scs']]]);
  });

  it('never puts the feed address into a log', async () => {
    const { logger } = await import('firebase-functions/v2');
    const { deps } = fakeDeps({ fetchFeed: async () => { throw new FeedFetchError('timeout'); } });
    await syncExternalCalendar(DB, 'cal1', NOW, deps);
    await syncExternalCalendar(DB, 'cal1', NOW, fakeDeps().deps);
    const logged = JSON.stringify([...vi.mocked(logger.info).mock.calls, ...vi.mocked(logger.warn).mock.calls]);
    expect(logged).toContain('feeds.example.org');
    expect(logged).not.toContain('token123');
    expect(logged).not.toContain('cal.ics');
  });
});

describe('runExternalCalendarSync', () => {
  it('syncs every subscribed calendar in turn with a pause; one failure never stops the loop', async () => {
    const sleep = vi.fn(async () => undefined);
    const readCalendar = vi.fn(async (key: string) => {
      if (key === 'boom') throw new Error('firestore down');
      return calendar({ okey: key, sourceUrl: `https://${key}.example.org/…` });
    });
    const { deps } = fakeDeps({
      listSubscribedCalendars: async () => ['c1', 'boom', 'c3'],
      readCalendar,
      readSourceUrl: async (key) => `https://${key}.example.org/feed.ics`,
      fetchFeed: async (url) => { if (url.includes('c3')) throw new FeedFetchError('http-error'); return 'BEGIN:VCALENDAR'; },
      sleep,
    });
    const r = await runExternalCalendarSync(NOW, deps);
    expect(r).toEqual({ calendars: 3, failed: 2 }); // c1 ok; boom threw; c3 could not be fetched
    // c1 is read three times: before the fetch, before the write (M3) and after it (F5a)
    expect(readCalendar.mock.calls.map((c) => c[0])).toEqual(['c1', 'c1', 'c1', 'boom', 'c3']);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(1000);
  });

  it('starts no new calendar once the nightly budget is used up', async () => {
    let t = 0;
    const readSourceUrl = vi.fn(async () => { t += 70_000; return 'https://feeds.example.org/cal.ics'; });
    const { deps } = fakeDeps({ listSubscribedCalendars: async () => ['c1', 'c2', 'c3'], readSourceUrl, nowMs: () => t });
    const r = await runExternalCalendarSync(NOW, deps);
    expect(r).toEqual({ calendars: 2, failed: 0 });
    expect(readSourceUrl).toHaveBeenCalledTimes(2);
  });
});

describe('orderSubscribedCalendars', () => {
  const DAY = 86_400_000;
  const day = (n: number) => new Date(n * DAY + 3 * 3600_000);
  const entry = (okey: string, over: Partial<SubscribedCalendarEntry> = {}): SubscribedCalendarEntry =>
    ({ okey, tenants: ['scs'], isArchived: false, sourceSyncedAt: '', sourceFailingSince: '', ...over });
  const healthy = (n: number, tenant = 'scs') =>
    Array.from({ length: n }, (_, i) => entry(`${tenant}-h${i}`, { tenants: [tenant], sourceSyncedAt: `2026120${i}000000` }));
  const failing = (n: number, tenant = 'scs') =>
    Array.from({ length: n }, (_, i) => entry(`${tenant}-f${i}`, { tenants: [tenant], sourceFailingSince: '20261201000000' }));

  it('interleaves healthy (by last sync) and failing calendars, caps at 5 per tenant, drops archived ones', () => {
    const order = orderSubscribedCalendars([...failing(2), ...healthy(4).reverse(), entry('gone', { isArchived: true })], day(0));
    expect(order).toEqual(['scs-h0', 'scs-f0', 'scs-h1', 'scs-f1', 'scs-h2']);
  });

  it('6 healthy + 2 failing: a failing one is retried every night, both within 2 nights', () => {
    const cals = [...healthy(6), ...failing(2)];
    const seen = new Set<string>();
    for (const n of [100, 101]) {
      const f = orderSubscribedCalendars(cals, day(n)).filter((k) => k.includes('-f'));
      expect(f.length).toBeGreaterThanOrEqual(1);
      f.forEach((k) => seen.add(k));
    }
    expect(seen).toEqual(new Set(['scs-f0', 'scs-f1']));
  });

  it('7 failing: rotates through all of them within 2 nights, whatever the day', () => {
    const cals = failing(7);
    for (const start of [0, 1, 2, 3, 4, 5, 6, 7]) {
      expect(orderSubscribedCalendars(cals, day(start))).toHaveLength(5);
      const seen = new Set([...orderSubscribedCalendars(cals, day(start)), ...orderSubscribedCalendars(cals, day(start + 1))]);
      expect(seen.size).toBe(7);
    }
  });

  it('round-robins across tenants ordered by tenantId (day 0: no rotation)', () => {
    const order = orderSubscribedCalendars([...healthy(3, 'scs'), ...healthy(2, 'p13')], day(0));
    expect(order).toEqual(['p13-h0', 'scs-h0', 'p13-h1', 'scs-h1', 'scs-h2']);
  });

  it('rotates the tenant that goes first by the day, so a tenant cut off by the budget one night leads the next', () => {
    const cals = [...healthy(2, 'a'), ...healthy(2, 'b'), ...healthy(2, 'c')];
    expect(orderSubscribedCalendars(cals, day(0)).slice(0, 3)).toEqual(['a-h0', 'b-h0', 'c-h0']);
    expect(orderSubscribedCalendars(cals, day(1)).slice(0, 3)).toEqual(['b-h0', 'c-h0', 'a-h0']);
    expect(orderSubscribedCalendars(cals, day(2)).slice(0, 3)).toEqual(['c-h0', 'a-h0', 'b-h0']);
    expect(orderSubscribedCalendars(cals, day(3)).slice(0, 3)).toEqual(['a-h0', 'b-h0', 'c-h0']);
  });

  it('healthy calendars still rotate by sourceSyncedAt', () => {
    const cals = healthy(6);
    expect(orderSubscribedCalendars(cals, day(0))).toEqual(['scs-h0', 'scs-h1', 'scs-h2', 'scs-h3', 'scs-h4']);
    cals[0] = { ...cals[0], sourceSyncedAt: '20261224000000' }; // h0 synced last night
    expect(orderSubscribedCalendars(cals, day(1))).toEqual(['scs-h1', 'scs-h2', 'scs-h3', 'scs-h4', 'scs-h5']);
  });

  it('charges a calendar only to its owning tenant tenants[0] (a padded tenant list eats no foreign quota)', () => {
    const padded = Array.from({ length: 5 }, (_, i) => entry(`a-${i}`, { tenants: ['a', 'b'], sourceSyncedAt: `2026120${i}000000` }));
    const order = orderSubscribedCalendars([...padded, ...healthy(5, 'b')], day(0));
    expect(order.filter((k) => k.startsWith('a-'))).toHaveLength(5);
    expect(order.filter((k) => k.startsWith('b-'))).toEqual(['b-h0', 'b-h1', 'b-h2', 'b-h3', 'b-h4']);
  });
});

describe('chunkWrites', () => {
  it('flushes at 400 operations', () => {
    const chunks = chunkWrites(Array.from({ length: 401 }, () => 10), (n) => n);
    expect(chunks.map((c) => c.length)).toEqual([400, 1]);
  });

  it('flushes before the batch would pass ~4 MiB', () => {
    const big = Math.floor(MAX_BATCH_BYTES / 3);
    const chunks = chunkWrites([big, big, big, big, 1], (n) => n);
    expect(chunks.map((c) => c.length)).toEqual([3, 2]);
  });

  it('a single item above the limit still gets its own batch', () => {
    expect(chunkWrites([MAX_BATCH_BYTES + 1, 1], (n) => n).map((c) => c.length)).toEqual([1, 1]);
  });
});

describe('noticeBody', () => {
  it('bounds the calendar name to NAME_LENGTH', () => {
    const body = noticeBody('x'.repeat(NAME_LENGTH + 50));
    expect(body).toContain('x'.repeat(NAME_LENGTH));
    expect(body).not.toContain('x'.repeat(NAME_LENGTH + 1));
  });
});

describe('withoutGoneGroups (F5d)', () => {
  const entry = (okey: string, owner: string, tenants = ['scs']) =>
    ({ okey, owner, tenants, isArchived: false, sourceSyncedAt: '', sourceFailingSince: '' });

  it('drops a group-owned subscription whose group is archived, missing or of another tenant', () => {
    const groups = new Map<string, Record<string, unknown> | undefined>([
      ['live', { tenants: ['scs'] }],
      ['archived', { tenants: ['scs'], isArchived: true }],
      ['foreign', { tenants: ['p13'] }],
      ['missing', undefined],
    ]);
    const kept = withoutGoneGroups([
      entry('t', 'org.scs'), entry('l', 'group.live'), entry('a', 'group.archived'), entry('f', 'group.foreign'), entry('m', 'group.missing'),
    ], groups);
    expect(kept.map((e) => e.okey)).toEqual(['t', 'l']);
  });
});

/** A minimal Firestore fake for failureRecipients: groups by key, users of a tenant. */
function recipientsDb(groups: Record<string, Record<string, unknown>>, users: { roles: Record<string, boolean>; personKey: string }[]): Firestore {
  return {
    collection: (name: string) => ({
      doc: (key: string) => ({ get: async () => ({ data: () => (name === 'groups' ? groups[key] : undefined) }) }),
      where: () => ({
        select: () => ({
          get: async () => ({
            docs: users.map((u) => ({ get: (field: string) => (field === 'roles.admin' ? u.roles['admin'] === true : field === 'personKey' ? u.personKey : undefined) })),
          }),
        }),
      }),
    }),
  } as unknown as Firestore;
}

describe('failureRecipients (F5d)', () => {
  const users = [{ roles: { admin: true }, personKey: 'tenant-admin' }, { roles: {}, personKey: 'member' }];

  it('tells the admins of a live owning group', async () => {
    const db = recipientsDb({ g1: { tenants: ['scs'], admins: [{ key: 'group-admin' }] } }, users);
    expect(await failureRecipients(db, calendar(), 'scs')).toEqual(['group-admin']);
  });

  it('treats an archived group as missing: the tenant admins hear of it', async () => {
    const db = recipientsDb({ g1: { tenants: ['scs'], isArchived: true, admins: [{ key: 'group-admin' }] } }, users);
    expect(await failureRecipients(db, calendar(), 'scs')).toEqual(['tenant-admin']);
  });
});

describe('firestoreSyncDeps.patchEventTenants (F7)', () => {
  it('updates only tenants on each key, batched — isArchived is never written', async () => {
    const updates: { path: string; data: Record<string, unknown> }[] = [];
    let commits = 0;
    const db = {
      collection: (name: string) => ({ doc: (key: string) => ({ path: `${name}/${key}` }) }),
      batch: () => ({
        update: (ref: { path: string }, data: Record<string, unknown>) => { updates.push({ path: ref.path, data }); },
        commit: async () => { commits += 1; },
      }),
    } as unknown as Firestore;
    const keys = Array.from({ length: 401 }, (_, i) => `k${i}`);
    await firestoreSyncDeps(db).patchEventTenants(keys, ['scs']);
    expect(commits).toBe(2);
    expect(updates).toHaveLength(401);
    expect(updates[0]).toEqual({ path: 'calevents/k0', data: { tenants: ['scs'] } });
    expect(updates.every((u) => Object.keys(u.data).join() === 'tenants')).toBe(true);
  });
});
