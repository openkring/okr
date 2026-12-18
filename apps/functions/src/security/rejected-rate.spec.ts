import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SecurityCountersCollection, SecurityEventCollection } from '@okr/shared-models';
import type { SecurityEventModel } from '@okr/shared-models';
import { FakeFirestore } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));

const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: log }));

vi.mock('../_shared/google-access-token', () => ({ googleAccessToken: async () => 'TOKEN' }));

const pushMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock('./operator-push', () => ({ notifyOperators: (e: SecurityEventModel) => pushMock.notify(e) }));

import { checkRejectedRate } from './rejected-rate';

const HOUR_END = '2026-12-17T13:00:00.000Z';
const NOW = new Date('2026-12-17T13:15:00.000Z');
const HOUR_MS = 3_600_000;

/** a point ending `hoursBack` hours before the last full hour */
const point = (hoursBack: number, value: number): unknown => {
  const end = Date.parse(HOUR_END) - hoursBack * HOUR_MS;
  return {
    interval: { startTime: new Date(end - HOUR_MS).toISOString().replace('.000', ''), endTime: new Date(end).toISOString().replace('.000', '') },
    value: { int64Value: String(value) },
  };
};
/** the answer: the last hour's count, then `others` hours before it of `each` */
const answer = (last: number | undefined, others = 168, each = 10): unknown => ({
  timeSeries: [{ points: [...(last === undefined ? [] : [point(0, last)]), ...Array.from({ length: others }, (_, i) => point(i + 1, each))] }],
});

const respond = vi.fn<(url: URL) => unknown>();
const fetchMock = vi.fn();
let db: FakeFirestore;
const events = (): SecurityEventModel[] =>
  db.ids(SecurityEventCollection).map((id) => db.dump(`${SecurityEventCollection}/${id}`) as unknown as SecurityEventModel);
const run = (now = NOW): Promise<void> => checkRejectedRate({ now, entries: [], signIns: [], deadline: Date.now() + 10_000 });
const isAppCheck = (url: URL): boolean => url.searchParams.get('filter')?.includes('firebaseappcheck') === true;

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  process.env['GCLOUD_PROJECT'] = 'proj-x';
  log.error.mockReset();
  pushMock.notify.mockReset().mockResolvedValue(true);
  respond.mockReset().mockImplementation(() => ({ timeSeries: [] }));
  fetchMock.mockReset().mockImplementation(async (url: URL) => ({ ok: true, status: 200, json: async () => respond(url) }));
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => fetchMock(new URL(url), init));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('checkRejectedRate', () => {
  it('reads both metrics for 7 days and the last full hour, one after the other', async () => {
    let open = 0;
    let overlap = false;
    fetchMock.mockImplementation(async (url: URL) => {
      if (++open > 1) overlap = true;
      await Promise.resolve();
      open--;
      return { ok: true, status: 200, json: async () => respond(url) };
    });
    await run();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(overlap).toBe(false);
    const [[fn, fnInit], [ac]] = fetchMock.mock.calls as [URL, RequestInit][];
    expect(`${fn.origin}${fn.pathname}`).toBe('https://monitoring.googleapis.com/v3/projects/proj-x/timeSeries');
    expect(fn.searchParams.get('filter')).toBe(
      'metric.type="run.googleapis.com/request_count" AND (metric.labels.response_code="401" OR metric.labels.response_code="403")',
    );
    expect(ac.searchParams.get('filter')).toBe(
      'metric.type="firebaseappcheck.googleapis.com/services/verification_count" AND metric.labels.result="DENY"',
    );
    expect(fn.searchParams.get('interval.endTime')).toBe(HOUR_END);
    expect(fn.searchParams.get('interval.startTime')).toBe(new Date(Date.parse(HOUR_END) - 169 * HOUR_MS).toISOString());
    expect(fn.searchParams.get('aggregation.alignmentPeriod')).toBe('3600s');
    expect(fn.searchParams.get('aggregation.perSeriesAligner')).toBe('ALIGN_DELTA');
    expect(fn.searchParams.get('aggregation.crossSeriesReducer')).toBe('REDUCE_SUM');
    expect((fnInit.headers as Record<string, string>)['Authorization']).toBe('Bearer TOKEN');
  });

  it('a spike raises rejectedBurst with the hour count and details.source, for both sources', async () => {
    respond.mockImplementation((url) => answer(isAppCheck(url) ? 5000 : 800));
    await run();
    const raised = events().sort((a, b) => (a.details['source'] < b.details['source'] ? -1 : 1));
    expect(raised).toHaveLength(2);
    expect(raised[0]).toMatchObject({ type: 'rejectedBurst', count: 5000, score: 30, tenants: ['system'], rules: ['rejected'], ip: '', uid: '' });
    expect(raised[0].details['source']).toBe('appCheck');
    expect(raised[1]).toMatchObject({ type: 'rejectedBurst', count: 800, details: expect.objectContaining({ source: 'functions' }) });
    expect(pushMock.notify).toHaveBeenCalledTimes(2);
  });

  it('compares the point that ends at the last full hour, whatever its position, and the mean over the 168 before', async () => {
    // newest first, but the newest point is an hour older: the last full hour has no point = 0
    respond.mockImplementation(() => ({ timeSeries: [{ points: [point(1, 900), ...Array.from({ length: 167 }, (_, i) => point(i + 2, 10))] }] }));
    await run();
    expect(events()).toHaveLength(0);
    // 100 against a mean of 15
    respond.mockImplementation(() => answer(100, 168, 15));
    db = new FakeFirestore();
    dbRef.current = db;
    await run();
    expect(events()).toHaveLength(1); // 100 >= floor 100 and 100 > 75
    expect(events()[0].details['source']).toBe('functions');
  });

  it('divides by 168 although hours without data have no point', async () => {
    // 84 hours of 20 and 84 missing: the mean is 10, so 100 > 50 raises; dividing by 84 gives 20 (limit 100): no event
    respond.mockImplementation((url) => (isAppCheck(url) ? { timeSeries: [] } : answer(100, 84, 20)));
    await run();
    expect(events()).toHaveLength(1);
  });

  it('parses int64Value as a string', async () => {
    respond.mockImplementation((url) => (isAppCheck(url) ? { timeSeries: [] } : answer(1234, 168, 1)));
    await run();
    expect(events()[0].count).toBe(1234);
  });

  it('runs once per hour: a second run in the same hour makes no request', async () => {
    await run();
    fetchMock.mockClear();
    await run(new Date(NOW.getTime() + 20 * 60_000));
    expect(fetchMock).not.toHaveBeenCalled();
    await run(new Date(NOW.getTime() + HOUR_MS)); // the next hour
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does nothing in the first 10 minutes after the full hour', async () => {
    await run(new Date('2026-12-17T13:09:59.000Z'));
    expect(fetchMock).not.toHaveBeenCalled();
    await run(new Date('2026-12-17T13:10:00.000Z'));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('no data raises nothing', async () => {
    respond.mockImplementation(() => ({}));
    await run();
    expect(events()).toHaveLength(0);
    expect(pushMock.notify).not.toHaveBeenCalled();
  });

  it('no spike raises nothing: below the floor or not five times the mean', async () => {
    respond.mockImplementation((url) => answer(isAppCheck(url) ? 999 : 99, 168, 1));
    await run();
    expect(events()).toHaveLength(0);
    respond.mockImplementation(() => answer(900, 168, 200));
    await run(new Date(NOW.getTime() + HOUR_MS));
    expect(events()).toHaveLength(0);
  });

  it('an API error throws the code only, after the other source was read; the failed one is tried again', async () => {
    fetchMock.mockImplementation(async (url: URL) =>
      isAppCheck(url) ? { ok: true, status: 200, json: async () => answer(5000) } : { ok: false, status: 429, json: async () => ({ error: 'secret' }) });
    await expect(run()).rejects.toMatchObject({ code: 429 });
    expect(events()).toHaveLength(1);
    expect(events()[0].details['source']).toBe('appCheck');
    expect(JSON.stringify(log.error.mock.calls)).not.toContain('secret');
    expect(JSON.stringify(log.error.mock.calls)).not.toContain('TOKEN');

    fetchMock.mockClear();
    fetchMock.mockImplementation(async (url: URL) => ({ ok: true, status: 200, json: async () => answer(isAppCheck(url) ? 5000 : 800) }));
    await run(new Date(NOW.getTime() + 5 * 60_000));
    expect(fetchMock).toHaveBeenCalledTimes(1); // only functions again
    expect(events()).toHaveLength(2);
  });

  it('a failing raise releases the claim, so the next run tries again', async () => {
    respond.mockImplementation(() => answer(5000));
    pushMock.notify.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'push' }));
    await expect(run()).rejects.toMatchObject({ code: 'push' });
    pushMock.notify.mockResolvedValue(true);
    await run();
    expect(events()).toHaveLength(2);
    expect(db.ids(SecurityCountersCollection)).toHaveLength(2);
  });

  it('aborts a request after 4 s', async () => {
    const spy = vi.spyOn(AbortSignal, 'timeout');
    await run();
    expect(spy).toHaveBeenCalledWith(4_000);
  });

  it('fails without GCLOUD_PROJECT instead of asking for project undefined', async () => {
    delete process.env['GCLOUD_PROJECT'];
    await expect(run()).rejects.toThrow('GCLOUD_PROJECT is not set');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
