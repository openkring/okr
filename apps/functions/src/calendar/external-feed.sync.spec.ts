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
  nextSourceState,
  noticeBody,
  orderSubscribedCalendars,
  planFeedWrites,
  runExternalCalendarSync,
  syncExternalCalendar,
} from './external-feed.sync';

const WINDOW = { from: '20251224', to: '20281224' };

function draft(okey: string, startDate = '20270101', contentHash = `h-${okey}`): ExternalDraft {
  return {
    okey, externalUid: `uid-${okey}`, contentHash, name: `Event ${okey}`, description: '', locations: [], url: '',
    startDate, startTime: '10:00', fullDay: false, durationMinutes: 60, endDate: '', state: 'definitive',
  };
}

function stored(okey: string, opts: Partial<StoredExternal> = {}): StoredExternal {
  return { okey, contentHash: `h-${okey}`, isArchived: false, startDate: '20270101', ...opts };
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
    sourceUrl: 'https://feeds.example.org/private/token123/cal.ics', sourceState: 'ok', sourceError: '', sourceFailingSince: '', ...over,
  };
}

function fakeDeps(over: Partial<CalendarSyncDeps> = {}) {
  const writes: { upserts: { okey: string; data: Record<string, unknown> }[]; archives: string[] }[] = [];
  const patches: Record<string, unknown>[] = [];
  const notified: string[] = [];
  const deps: CalendarSyncDeps = {
    readCalendar: async () => calendar(),
    fetchFeed: async () => 'BEGIN:VCALENDAR',
    parse: async () => ({ drafts: [draft('a'), draft('b', '20270101', 'new')], skipped: 1, truncated: false, timedOut: false }),
    loadStored: async () => [stored('b'), stored('gone')],
    writeEvents: async (upserts, archives) => { writes.push({ upserts, archives }); },
    patchCalendar: async (_key, patch) => { patches.push(patch); },
    notifyFailure: async (cal) => { notified.push(cal.okey); },
    listSubscribedCalendars: async () => [],
    sleep: async () => undefined,
    ...over,
  };
  return { deps, writes, patches, notified };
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
      return calendar({ okey: key, sourceUrl: `https://${key}.example.org/feed.ics` });
    });
    const { deps } = fakeDeps({
      listSubscribedCalendars: async () => ['c1', 'boom', 'c3'],
      readCalendar,
      fetchFeed: async (url) => { if (url.includes('c3')) throw new FeedFetchError('http-error'); return 'BEGIN:VCALENDAR'; },
      sleep,
    });
    const r = await runExternalCalendarSync(NOW, deps);
    expect(r).toEqual({ calendars: 3, failed: 2 }); // c1 ok; boom threw; c3 could not be fetched
    expect(readCalendar.mock.calls.map((c) => c[0])).toEqual(['c1', 'boom', 'c3']);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(1000);
  });

  it('starts no new calendar once the nightly budget is used up', async () => {
    let t = 0;
    const readCalendar = vi.fn(async (key: string) => { t += 70_000; return calendar({ okey: key }); });
    const { deps } = fakeDeps({ listSubscribedCalendars: async () => ['c1', 'c2', 'c3'], readCalendar, nowMs: () => t });
    const r = await runExternalCalendarSync(NOW, deps);
    expect(r).toEqual({ calendars: 2, failed: 0 });
    expect(readCalendar).toHaveBeenCalledTimes(2);
  });
});

describe('orderSubscribedCalendars', () => {
  const entry = (okey: string, over: Partial<SubscribedCalendarEntry> = {}): SubscribedCalendarEntry =>
    ({ okey, tenants: ['scs'], isArchived: false, sourceSyncedAt: '', sourceFailingSince: '', ...over });

  it('healthy calendars first by last sync, then failing ones by the start of their failure series; archived dropped', () => {
    const order = orderSubscribedCalendars([
      entry('fail-new', { sourceSyncedAt: '20200101000000', sourceFailingSince: '20261220000000' }),
      entry('ok-late', { sourceSyncedAt: '20261223000000' }),
      entry('fail-old', { sourceFailingSince: '20261201000000' }),
      entry('ok-never'),
      entry('ok-early', { sourceSyncedAt: '20261201000000' }),
      entry('gone', { isArchived: true }),
    ]);
    expect(order).toEqual(['ok-never', 'ok-early', 'ok-late', 'fail-old', 'fail-new']);
  });

  it('takes at most 5 calendars per tenant per run, healthy ones first', () => {
    const many = [
      ...Array.from({ length: 4 }, (_, i) => entry(`f${i}`, { sourceFailingSince: `2026120${i}000000` })),
      ...Array.from({ length: 4 }, (_, i) => entry(`h${i}`, { sourceSyncedAt: `2026120${i}000000` })),
      entry('other', { tenants: ['p13'] }),
    ];
    expect(orderSubscribedCalendars(many)).toEqual(['other', 'h0', 'h1', 'h2', 'h3', 'f0']);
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
