import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SecurityActivityCollection, SecurityCountersCollection, SecurityEventCollection, SecurityLockCollection, SecurityLockDocId } from '@okr/shared-models';
import type { SecurityEventModel } from '@okr/shared-models';
import { FakeFieldValue, FakeFirestore } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
  FieldValue: FakeFieldValue,
}));

const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: log }));

vi.mock('../_shared/google-access-token', () => ({ googleAccessToken: async () => 'TOKEN' }));

const pushMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock('./operator-push', () => ({ notifyOperators: (e: SecurityEventModel) => pushMock.notify(e) }));

const raiseSpy = vi.hoisted(() => ({ calls: [] as { input: { subject: string }; options: unknown }[] }));
vi.mock('./raise-and-notify', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./raise-and-notify')>();
  return {
    raiseAndNotify: (input: { subject: string }, options?: unknown) => {
      raiseSpy.calls.push({ input, options });
      return actual.raiseAndNotify(input as never, options as never);
    },
  };
});

import { checkBaselines } from './baselines';
import { storedRaiseOf } from './raise-surely';

const HOUR_END = '2026-12-17T13:00:00.000Z';
const NOW = new Date('2026-12-17T13:15:00.000Z');
const HOUR_MS = 3_600_000;
const GIB = 1024 ** 3;

const DELETES = 'firestore.googleapis.com/document/delete_count';
const READS = 'firestore.googleapis.com/document/read_count';
const EGRESS = 'storage.googleapis.com/network/sent_bytes_count';

const point = (end: number, value: number): unknown => ({
  interval: { startTime: new Date(end - HOUR_MS).toISOString(), endTime: new Date(end).toISOString() },
  value: { int64Value: String(value) },
});
/** an answer with `each` for the hours before and `last` for the hours in `lastHours` (hours back from the last full hour, 0 = the last) */
const answer = (last: number, each = 10, lastHours: number[] = [0], from = 1, to = 172): unknown => ({
  timeSeries: [{
    points: [
      ...lastHours.map((h) => point(Date.parse(HOUR_END) - h * HOUR_MS, last)),
      ...Array.from({ length: to - from + 1 }, (_, i) => from + i).filter((h) => !lastHours.includes(h)).map((h) => point(Date.parse(HOUR_END) - h * HOUR_MS, each)),
    ],
  }],
});
const metricOf = (url: URL): string => /metric\.type="([^"]+)"/.exec(url.searchParams.get('filter') ?? '')?.[1] ?? '';

const respond = vi.fn<(url: URL) => unknown>();
const fetchMock = vi.fn();
let db: FakeFirestore;
const events = (): SecurityEventModel[] =>
  db.ids(SecurityEventCollection).map((id) => db.dump(`${SecurityEventCollection}/${id}`) as unknown as SecurityEventModel);
const activities = (): Record<string, unknown>[] =>
  db.ids(SecurityActivityCollection).map((id) => ({ id, ...db.dump(`${SecurityActivityCollection}/${id}`) }));
const run = (now = NOW, deadline = Date.now() + 30_000): Promise<void> => checkBaselines({ now, entries: [], signIns: [], deadline, report: vi.fn() });
const quiet = (): unknown => answer(5, 5);

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  process.env['GCLOUD_PROJECT'] = 'proj-x';
  log.error.mockReset();
  log.warn.mockReset();
  raiseSpy.calls.length = 0;
  pushMock.notify.mockReset().mockResolvedValue(true);
  respond.mockReset().mockImplementation(quiet);
  fetchMock.mockReset().mockImplementation(async (url: URL) => ({ ok: true, status: 200, json: async () => respond(url) }));
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => fetchMock(new URL(url), init));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('checkBaselines: the hourly metrics', () => {
  it('reads the three metrics one after the other, 168 hours before the oldest hour it may evaluate', async () => {
    let open = 0;
    let overlap = false;
    fetchMock.mockImplementation(async (url: URL) => {
      if (++open > 1) overlap = true;
      await Promise.resolve();
      open--;
      return { ok: true, status: 200, json: async () => respond(url) };
    });
    await run();
    expect(overlap).toBe(false);
    const urls = (fetchMock.mock.calls as [URL][]).map(([u]) => u);
    expect(urls.map(metricOf)).toEqual([DELETES, READS, EGRESS]);
    expect(urls[0].searchParams.get('interval.endTime')).toBe(HOUR_END);
    expect(urls[0].searchParams.get('interval.startTime')).toBe(new Date(Date.parse(HOUR_END) - 172 * HOUR_MS).toISOString());
    expect(urls[0].searchParams.get('aggregation.perSeriesAligner')).toBe('ALIGN_DELTA');
  });

  it('a deletes spike raises massWipe on the project, once per hour', async () => {
    respond.mockImplementation((url) => (metricOf(url) === DELETES ? answer(6000, 100) : quiet()));
    await run();
    const [event, ...rest] = events();
    expect(rest).toHaveLength(0);
    expect(event).toMatchObject({ type: 'ransomware', rules: ['massWipe'], score: 90, count: 6000, tenants: ['system'], uid: '' });
    expect(event.details['metric']).toBe('deletes');
    expect(pushMock.notify).toHaveBeenCalledTimes(1);
    const [activity, ...others] = activities();
    expect(others).toHaveLength(0);
    expect(activity).toMatchObject({ type: 'ransomware', functionName: 'securitySweep', details: expect.objectContaining({ signal: 'massWipe', metric: 'deletes' }) });
    expect(activity['at']).toBe('2026-12-17T12:59:59.999Z');

    fetchMock.mockClear();
    await run(new Date(NOW.getTime() + 20 * 60_000));
    expect(fetchMock).not.toHaveBeenCalled(); // claimed
    expect(events()).toHaveLength(1);
  });

  it('reads and egress are W6 with one subject each; the project never locks', async () => {
    respond.mockImplementation((url) => (metricOf(url) === READS ? answer(2_000_000, 1000) : metricOf(url) === EGRESS ? answer(20 * GIB, GIB / 10) : answer(900, 10)));
    await run();
    const raised = events();
    expect(raised.map((e) => [e.rules[0], e.details['metric']]).sort()).toEqual([
      ['exfiltration', 'egress'], ['exfiltration', 'reads'], ['massWipe', 'deletes']]);
    expect(raised.find((e) => e.details['metric'] === 'reads')).toMatchObject({ score: 80, count: 2_000_000 });
    expect(raiseSpy.calls.map((c) => c.input.subject).sort()).toEqual(['exfiltration:egress', 'exfiltration:reads', 'massWipe:project']);
    for (const c of raiseSpy.calls) expect(c.options).not.toMatchObject({ autoLock: true });
  });

  it('10 times the usual level below the floor raises nothing; neither does a high level that is usual', async () => {
    respond.mockImplementation((url) => (metricOf(url) === DELETES ? answer(450, 1) : metricOf(url) === READS ? answer(900_000, 400_000) : answer(1 * GIB, 0)));
    await run();
    expect(events()).toHaveLength(0);
    expect(activities()).toHaveLength(0);
  });

  it('hours without a point count as 0: a new metric is judged by the floor alone', async () => {
    respond.mockImplementation((url) => (metricOf(url) === DELETES ? { timeSeries: [{ points: [point(Date.parse(HOUR_END), 800)] }] } : {}));
    await run();
    expect(events()).toHaveLength(1);
    // a long gap does not hide a spike: 200 hours of 70 over 168 is a mean of 70 only when all are there
    db = new FakeFirestore();
    dbRef.current = db;
    respond.mockImplementation((url) => (metricOf(url) === DELETES ? answer(800, 70, [0], 1, 84) : quiet()));
    await run();
    expect(events()).toHaveLength(1); // mean 35, 800 > 350
  });

  it('a failing read of one metric still evaluates the others and reports the code; the failed one is read again', async () => {
    fetchMock.mockImplementation(async (url: URL) =>
      metricOf(url) === READS ? { ok: false, status: 429, json: async () => ({ error: 'secret' }) } : { ok: true, status: 200, json: async () => answer(metricOf(url) === DELETES ? 6000 : 20 * GIB, 10) });
    await expect(run()).rejects.toMatchObject({ code: 429 });
    expect(events().map((e) => e.details['metric']).sort()).toEqual(['deletes', 'egress']);
    expect(JSON.stringify(log.error.mock.calls)).not.toContain('secret');
    expect(JSON.stringify(log.error.mock.calls)).not.toContain('TOKEN');

    fetchMock.mockClear();
    fetchMock.mockImplementation(async (url: URL) => ({ ok: true, status: 200, json: async () => answer(metricOf(url) === READS ? 2_000_000 : 5, 5) }));
    await run(new Date(NOW.getTime() + 5 * 60_000));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(events()).toHaveLength(3);
  });

  it('evaluates an hour only once it is 10 minutes old', async () => {
    await run(new Date('2026-12-17T13:09:59.000Z'));
    expect(new URL(String((fetchMock.mock.calls[0] as [URL])[0])).searchParams.get('interval.endTime')).toBe('2026-12-17T12:00:00.000Z');
    fetchMock.mockClear();
    await run(new Date('2026-12-17T13:10:00.000Z'));
    expect((fetchMock.mock.calls[0] as [URL])[0].searchParams.get('interval.endTime')).toBe(HOUR_END);
  });

  it('catches up on the three hours before, not on older ones', async () => {
    // spikes 2 and 4 hours before the last full hour; the sweeps in between did not run
    respond.mockImplementation((url) => (metricOf(url) === DELETES ? answer(6000, 10, [2, 4]) : quiet()));
    await run();
    const hours = activities().map((a) => a['at']).sort();
    expect(hours).toEqual(['2026-12-17T10:59:59.999Z']);
    expect(events()).toHaveLength(1);
  });

  it('an open maintenance or deploy window of the hour records the activity and raises nothing; an unknown one raises', async () => {
    respond.mockImplementation((url) => (metricOf(url) === DELETES ? answer(6000, 10) : quiet()));
    await db.doc(`${SecurityCountersCollection}/deployWindow`).set({ kind: 'maintenance', from: '2026-12-17T12:20:00.000Z', until: '2026-12-17T12:50:00.000Z' });
    await run();
    expect(events()).toHaveLength(0);
    expect(activities()).toHaveLength(1);
    expect(activities()[0]['details']).toMatchObject({ signal: 'massWipe', window: 'maintenance' });

    db = new FakeFirestore();
    dbRef.current = db;
    await db.doc(`${SecurityCountersCollection}/deployWindow`).set({ kind: 'maintenance', from: 'garbage', until: 'x' });
    await run();
    expect(events()).toHaveLength(1);
    expect(activities()[0]['details']).toMatchObject({ window: 'unknown' });
  });

  it('the same hour on the previous days: a nightly job is no spike, a bigger one is', async () => {
    // 6000 now and 6000 and 5000 at the same hour one and two days back
    respond.mockImplementation((url) => (metricOf(url) === DELETES ? answer(6000, 10, [0, 24, 48]) : quiet()));
    await run();
    expect(events()).toHaveLength(0);
    db = new FakeFirestore();
    dbRef.current = db;
    respond.mockImplementation((url) => (metricOf(url) === DELETES ? answer(12001, 10, [0], 1, 172) : quiet()));
    await run();
    expect(events()).toHaveLength(1);
    // the neighbour hour of the day before counts too (late start)
    db = new FakeFirestore();
    dbRef.current = db;
    respond.mockImplementation((url) => {
      if (metricOf(url) !== DELETES) return quiet();
      const base = answer(6000, 10) as { timeSeries: { points: unknown[] }[] };
      base.timeSeries[0].points.push(point(Date.parse(HOUR_END) - 25 * HOUR_MS, 4000));
      return base;
    });
    await run();
    expect(events()).toHaveLength(0);
  });

  it('a failing raise marks its activity with the raise, keeps the claim; the next sweep raises it again', async () => {
    respond.mockImplementation((url) => (metricOf(url) === DELETES ? answer(6000, 10) : quiet()));
    pushMock.notify.mockRejectedValue(Object.assign(new Error('x'), { code: 'unavailable' }));
    vi.useFakeTimers();
    const done = run(NOW, Date.now() + 30_000);
    await vi.advanceTimersByTimeAsync(40_000);
    await done; // the pickup runs first: nothing marked yet, so the run itself ends well
    vi.useRealTimers();
    expect(activities()[0]['details']).toMatchObject({ raiseFailed: 'true', autoLock: 'false' });
    pushMock.notify.mockResolvedValue(true);
    await run(new Date(NOW.getTime() + 5 * 60_000));
    expect((activities()[0]['details'] as Record<string, unknown>)['raiseFailed']).toBeUndefined();
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({ count: 6000, rules: ['massWipe'] });
  });
});

describe('checkBaselines: alarms that could not be sent', () => {
  const at = (minAgo: number): string => new Date(NOW.getTime() - minAgo * 60_000).toISOString();
  const mark = (id: string, minAgo: number, over: Record<string, unknown> = {}, details: Record<string, string> = {}): void => {
    db.seed(`${SecurityActivityCollection}/${id}`, {
      type: 'ransomware', tenants: ['system'], at: at(minAgo), functionName: 'wipeCheck', loginName: 'acct@x', uid: '',
      details: {
        signal: 'massWipe', writer: 'acct@x', raiseFailed: 'true', autoLock: 'true',
        ...storedRaiseOf({
          type: 'ransomware', tenants: [], subject: `massWipe:${details['writer'] ?? 'acct@x'}`, rules: ['massWipe'], score: 90, activityKey: id,
          at: new Date(NOW.getTime() - minAgo * 60_000), count: 120, fields: {},
        }).fields,
        ...details,
      }, ...over,
    });
  };

  it('raises a marked activity again with its rule, score and subject, and clears the marks', async () => {
    mark('a1', 20);
    await run();
    const [event] = events();
    expect(event).toMatchObject({ type: 'ransomware', rules: ['massWipe'], score: 90, count: 120, loginName: 'acct@x', activityKeys: ['a1'] });
    expect(raiseSpy.calls.find((c) => c.input.subject === 'massWipe:acct@x')).toBeTruthy();
    const details = db.dump(`${SecurityActivityCollection}/a1`)['details'] as Record<string, unknown>;
    expect(details['raiseFailed']).toBeUndefined();
    expect(details['autoLock']).toBeUndefined();
  });

  it('passes the lock on only when it was decided, the activity is younger than an hour and no window is open now', async () => {
    mark('young', 20);
    mark('old', 90, {}, { writer: 'other@x' });
    mark('decidedNo', 10, {}, { writer: 'third@x', autoLock: 'false' });
    await run();
    const lockOf = (subject: string): unknown => (raiseSpy.calls.find((c) => c.input.subject === subject)?.options as { autoLock?: boolean }).autoLock;
    expect(lockOf('massWipe:acct@x')).toBe(true);
    expect(lockOf('massWipe:other@x')).toBe(false);
    expect(lockOf('massWipe:third@x')).toBe(false);

    db = new FakeFirestore();
    dbRef.current = db;
    raiseSpy.calls.length = 0;
    mark('young', 20);
    await db.doc(`${SecurityCountersCollection}/deployWindow`).set({ kind: 'deploy', from: at(30), until: new Date(NOW.getTime() + 60_000).toISOString() });
    await run();
    expect(lockOf('massWipe:acct@x')).toBe(false);
  });

  it('a picked-up alarm locks at most once: it reaches the claims of the original raise', async () => {
    mark('a1', 20);
    await run();
    const lock = (): Record<string, unknown> | undefined => db.dump(`${SecurityLockCollection}/${SecurityLockDocId}`);
    expect(lock()).toMatchObject({ readOnly: true });
    db.seed(`${SecurityLockCollection}/${SecurityLockDocId}`, { ...lock(), readOnly: false }); // the operator lifts it
    mark('a1', 20); // marked again, as after a failed push
    await run(new Date(NOW.getTime() + 60_000));
    expect(lock()).toMatchObject({ readOnly: false });
  });

  it('clears the mark by the document id, not by the stored activity key', async () => {
    mark('a1', 20);
    const details = db.dump(`${SecurityActivityCollection}/a1`)?.['details'] as Record<string, string>;
    db.seed(`${SecurityActivityCollection}/a1`, { ...db.dump(`${SecurityActivityCollection}/a1`), details: { ...details, ...storedRaiseOf({
      type: 'ransomware', tenants: [], subject: 'massWipe:acct@x', rules: ['massWipe'], score: 90, activityKey: 'other', at: new Date(NOW.getTime() - 20 * 60_000), fields: {} }).fields } });
    await run();
    expect((db.dump(`${SecurityActivityCollection}/a1`)?.['details'] as Record<string, unknown>)['raiseFailed']).toBeUndefined();
    expect(events()[0].activityKeys).toEqual(['a1']);
  });

  it('leaves what is older than 24 hours and activities without the mark, takes the oldest 50 first', async () => {
    mark('stale', 25 * 60);
    db.seed(`${SecurityActivityCollection}/clean`, { type: 'ransomware', tenants: ['system'], at: at(5), details: { signal: 'massWipe', writer: 'c@x' } });
    for (let i = 0; i < 52; i++) mark(`m${String(i).padStart(2, '0')}`, 600 - i, {}, { writer: `w${i}@x` });
    await run();
    expect(events()).toHaveLength(50);
    expect(raiseSpy.calls.some((c) => c.input.subject === 'massWipe:w0@x')).toBe(true);
    expect(raiseSpy.calls.some((c) => c.input.subject === 'massWipe:w51@x')).toBe(false);
    expect(db.dump(`${SecurityActivityCollection}/stale`)?.['details']).toMatchObject({ raiseExpired: 'true' });
    expect((db.dump(`${SecurityActivityCollection}/m51`)['details'] as Record<string, unknown>)['raiseFailed']).toBe('true');
  });

  it('closes marks older than 24 hours or without readable data; a full read makes room for a fresh one', async () => {
    for (let i = 0; i < 250; i++) mark(`old${i}`, 25 * 60 + i);
    db.seed(`${SecurityActivityCollection}/blank`, { type: 'ransomware', tenants: ['system'], at: at(5), details: { signal: 'massWipe', raiseFailed: 'true' } });
    mark('fresh', 10, {}, { writer: 'fresh@x' });
    await run();
    expect(raiseSpy.calls.map((c) => c.input.subject)).toEqual(['massWipe:fresh@x']);
    const closed = db.dump(`${SecurityActivityCollection}/old249`)?.['details'] as Record<string, unknown>;
    expect(closed).toMatchObject({ raiseExpired: 'true' });
    expect(closed['raiseFailed']).toBeUndefined();
    expect(Object.keys(closed).some((k) => k.startsWith('raiseInput'))).toBe(false);
    expect(db.dump(`${SecurityActivityCollection}/blank`)?.['details']).toMatchObject({ raiseExpired: 'true' });
    expect(log.error.mock.calls).toContainEqual(['securitySweep: 251 failed raises closed, stale or unreadable']);
    fetchMock.mockClear();
    raiseSpy.calls.length = 0;
    await run(new Date(NOW.getTime() + 60_000));
    expect(raiseSpy.calls).toHaveLength(0); // nothing is read again
  });

  it('runs before the metrics and leaves them 10 s of the step', async () => {
    mark('a1', 20);
    const order: string[] = [];
    pushMock.notify.mockImplementation(async () => { order.push('raise'); return true; });
    fetchMock.mockImplementation(async (url: URL) => { order.push('read'); return { ok: true, status: 200, json: async () => respond(url) }; });
    await run();
    expect(order[0]).toBe('raise');
    expect(order).toContain('read');
    // a step with 9 s left leaves nothing to the pickup
    pushMock.notify.mockClear();
    mark('a2', 20, {}, { writer: 'late@x' });
    await run(new Date(NOW.getTime() + 60 * 60_000 + 1000), Date.now() + 9_000);
    expect(pushMock.notify).not.toHaveBeenCalled();
  });

  it('one that fails again keeps its mark and does not stop the others; the step reports it', async () => {
    mark('bad', 40, { loginName: 'bad@x' }, { writer: 'bad@x' });
    mark('good', 30, {}, { writer: 'good@x' });
    pushMock.notify.mockImplementation(async (e: SecurityEventModel) => {
      if (e.loginName === 'bad@x') throw Object.assign(new Error('x'), { code: 'unavailable' });
      return true;
    });
    vi.useFakeTimers();
    const done = run(NOW, Date.now() + 60_000).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(60_000);
    const result = await done;
    vi.useRealTimers();
    expect(result).toMatchObject({ code: 'raiseFailed' });
    const markOf = (id: string): unknown => (db.dump(`${SecurityActivityCollection}/${id}`)?.['details'] as Record<string, unknown>)['raiseFailed'];
    expect(markOf('bad')).toBe('true');
    expect(db.dump(`${SecurityActivityCollection}/bad`)?.['details']).toMatchObject({ autoLock: 'true' }); // the stored decision stays
    expect(markOf('good')).toBeUndefined();
  });

  it('does not double an event that was stored before the failure', async () => {
    mark('a1', 20);
    pushMock.notify.mockRejectedValue(Object.assign(new Error('x'), { code: 'unavailable' })); // stored, then the push failed
    vi.useFakeTimers();
    const first = run(NOW, Date.now() + 60_000).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(60_000);
    await first;
    vi.useRealTimers();
    expect(events()).toHaveLength(1);
    pushMock.notify.mockResolvedValue(true);
    await run(new Date(NOW.getTime() + 60_000));
    expect(events()).toHaveLength(1);
    expect(events()[0].count).toBe(120);
    expect(db.dump(`${SecurityActivityCollection}/a1`)?.['details']).not.toHaveProperty('raiseFailed');
  });

  it('is isolated from the metrics: a failing metric read does not stop the pickup', async () => {
    mark('a1', 20);
    fetchMock.mockImplementation(async () => ({ ok: false, status: 500, json: async () => ({}) }));
    await expect(run()).rejects.toMatchObject({ code: 500 });
    expect(events()).toHaveLength(1);
  });

  it('logs no writer, uid or email', async () => {
    mark('a1', 20);
    await run();
    expect(JSON.stringify([...log.error.mock.calls, ...log.warn.mock.calls, ...log.info.mock.calls])).not.toContain('acct@x');
  });
});
