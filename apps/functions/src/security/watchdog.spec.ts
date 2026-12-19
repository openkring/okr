import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SecurityCountersCollection, SecurityEventCollection } from '@okr/shared-models';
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

const sentry = vi.hoisted(() => ({ report: vi.fn() }));
vi.mock('../srv/sentry', () => ({ reportToSentry: (r: unknown) => sentry.report(r) }));

vi.mock('../srv/push', () => ({ pushToPersons: vi.fn() }));
const pushMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock('./operator-push', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./operator-push')>()),
  notifyOperators: (e: SecurityEventModel) => pushMock.notify(e),
}));

const eventsMock = vi.hoisted(() => ({ raise: vi.fn() }));
vi.mock('./events', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./events')>();
  eventsMock.raise.mockImplementation(actual.raiseEvent);
  return { ...actual, raiseEvent: (i: unknown) => eventsMock.raise(i) };
});

import { runSecurityWatchdog } from './watchdog';

const NOW = new Date('2026-12-17T12:00:00.000Z');
const ago = (minutes: number, now = NOW): string => new Date(now.getTime() - minutes * 60_000).toISOString();
const HEALTH = `${SecurityCountersCollection}/health`;

let db: FakeFirestore;
const events = (): SecurityEventModel[] =>
  db.ids(SecurityEventCollection).map((id) => db.dump(`${SecurityEventCollection}/${id}`) as unknown as SecurityEventModel);
const health = (): Record<string, unknown> | undefined => db.dump(HEALTH);
const reports = (): { message: string; level?: string; tags?: Record<string, string>; extra?: Record<string, unknown>; fingerprint?: string[] }[] =>
  sentry.report.mock.calls.map((c) => c[0]);

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  db = new FakeFirestore();
  dbRef.current = db;
  for (const m of [log.warn, log.error, log.info, sentry.report, pushMock.notify]) m.mockReset();
  pushMock.notify.mockResolvedValue(true);
  const actual = await vi.importActual<typeof import('./events')>('./events');
  eventsMock.raise.mockReset().mockImplementation(actual.raiseEvent);
});

describe('runSecurityWatchdog: sweepDown', () => {
  it('raises detectionDown, pushes and reports to Sentry when sweepAt is 31 minutes old', async () => {
    db.seed(HEALTH, { sweepAt: ago(31), sweepError: '' });
    await runSecurityWatchdog(NOW);
    const [event] = events();
    expect(events()).toHaveLength(1);
    expect(event).toMatchObject({ type: 'detectionDown', tenants: ['system'], rules: ['sweepDown'], score: 90, severity: 'high', status: 'open' });
    expect(event.dedupeKey).toMatch(/^[0-9a-f]{16}\|detectionDown\|2026121712$/); // hashed subject, never the name
    expect(pushMock.notify).toHaveBeenCalledTimes(1);
    expect(pushMock.notify.mock.calls[0][0]).toMatchObject({ okey: db.ids(SecurityEventCollection)[0], type: 'detectionDown' });
    expect(reports()).toHaveLength(1);
    expect(reports()[0]).toMatchObject({
      level: 'error', tags: { finding: 'sweepDown' }, fingerprint: ['securityWatchdog', 'sweepDown'], extra: { sweepAgeMinutes: 31 },
    });
  });

  it('does nothing when sweepAt is 29 minutes old', async () => {
    db.seed(HEALTH, { sweepAt: ago(29), sweepError: '' });
    await runSecurityWatchdog(NOW);
    expect(events()).toHaveLength(0);
    expect(sentry.report).not.toHaveBeenCalled();
    expect(pushMock.notify).not.toHaveBeenCalled();
    expect(health()?.['reported']).toBeUndefined();
  });

  describe('when the sweep never wrote a valid time', () => {
    const later = (minutes: number): Date => new Date(NOW.getTime() + minutes * 60_000);

    it.each<[string, Record<string, unknown> | undefined]>([
      ['without a health doc', undefined], ['without sweepAt', { sweepError: 'bursts: boom' }], ['with an invalid sweepAt', { sweepAt: 'soon' }],
    ])('%s: notes the start once and reports after 30 minutes', async (_name, seed) => {
      if (seed) db.seed(HEALTH, seed);
      await runSecurityWatchdog(NOW);
      expect(health()).toEqual({ ...seed, watchedSince: NOW.toISOString() });
      await runSecurityWatchdog(later(30));
      expect(health()?.['watchedSince']).toBe(NOW.toISOString());
      expect(sentry.report).not.toHaveBeenCalled();
      await runSecurityWatchdog(later(60));
      expect(events()).toEqual([expect.objectContaining({ type: 'detectionDown', rules: ['sweepDown'] })]);
      expect(pushMock.notify).toHaveBeenCalledTimes(1);
      expect(reports()).toEqual([expect.objectContaining({ level: 'error', tags: { finding: 'sweepDown' }, extra: { watchedMinutes: 60 } })]);
    });

    it('a valid sweepAt ends it, whatever watchedSince says', async () => {
      db.seed(HEALTH, { watchedSince: ago(600), sweepAt: ago(5), sweepError: '' });
      await runSecurityWatchdog(NOW);
      expect(sentry.report).not.toHaveBeenCalled();
      expect(health()?.['watchedSince']).toBe(ago(600));
    });

    it('a start that cannot be stored fails the run, but not the other findings', async () => {
      db.seed(HEALTH, { pushFailedAt: ago(3) });
      vi.spyOn(db, 'runTransaction').mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'unavailable' }));
      await expect(runSecurityWatchdog(NOW)).rejects.toMatchObject({ code: 'unavailable' });
      expect(events().map((e) => e.rules)).toEqual([['pushFailed']]);
    });
  });

  it('reports the same outage once per 6 h 15, then again: the push allows one per 6 h of its own clock', async () => {
    db.seed(HEALTH, { sweepAt: ago(31) });
    await runSecurityWatchdog(NOW);
    await runSecurityWatchdog(new Date(NOW.getTime() + 30 * 60_000));
    await runSecurityWatchdog(new Date(NOW.getTime() + 6 * 3_600_000 + 14 * 60_000));
    expect(sentry.report).toHaveBeenCalledTimes(1);
    expect(pushMock.notify).toHaveBeenCalledTimes(1);
    expect(events()).toHaveLength(1);
    await runSecurityWatchdog(new Date(NOW.getTime() + 6 * 3_600_000 + 15 * 60_000));
    expect(sentry.report).toHaveBeenCalledTimes(2);
    expect(pushMock.notify).toHaveBeenCalledTimes(2);
    expect(health()?.['reported']).toMatchObject({ sweepDown: new Date(NOW.getTime() + 6 * 3_600_000 + 15 * 60_000).toISOString() });
    expect(health()?.['sweepAt']).toBeDefined(); // the doc of the sweep is merged into, not replaced
  });

  it('when the event cannot be raised: reports to Sentry, frees the window and fails, so the next run tries again', async () => {
    db.seed(HEALTH, { sweepAt: ago(31) });
    eventsMock.raise.mockRejectedValueOnce(Object.assign(new Error('nope for a@b.ch'), { code: 'unavailable' }));
    await expect(runSecurityWatchdog(NOW)).rejects.toBeDefined();
    expect(reports()).toHaveLength(1);
    expect(JSON.stringify(log.error.mock.calls)).not.toContain('a@b.ch');
    expect(pushMock.notify).not.toHaveBeenCalled();
    expect((health()?.['reported'] as Record<string, string> | undefined)?.['sweepDown'] ?? '').toBe('');
    await runSecurityWatchdog(new Date(NOW.getTime() + 30 * 60_000));
    expect(events()).toHaveLength(1);
    expect(pushMock.notify).toHaveBeenCalledTimes(1);
  });
});

describe('runSecurityWatchdog: pushFailed', () => {
  it('reports a push failure since the last report to Sentry once, as an event without a push', async () => {
    db.seed(HEALTH, { sweepAt: ago(5), sweepError: '', pushFailedAt: ago(3), pushFailedEventKey: 'EVENTKEY1' });
    await runSecurityWatchdog(NOW);
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({ type: 'detectionDown', tenants: ['system'], rules: ['pushFailed'], score: 90 });
    expect(pushMock.notify).not.toHaveBeenCalled();
    expect(reports()).toHaveLength(1);
    expect(reports()[0]).toMatchObject({ tags: { finding: 'pushFailed' }, fingerprint: ['securityWatchdog', 'pushFailed'] });
    expect(JSON.stringify(reports())).not.toContain('EVENTKEY1');
    const next = new Date(NOW.getTime() + 30 * 60_000);
    db.seed(HEALTH, { ...health(), sweepAt: ago(5, next) });
    await runSecurityWatchdog(next);
    expect(reports()).toHaveLength(1);
  });

  it('never reports the same failure twice, even after 6 h; a newer one after the window is reported', async () => {
    db.seed(HEALTH, { sweepAt: ago(5), pushFailedAt: ago(3) });
    await runSecurityWatchdog(NOW);
    const later = new Date(NOW.getTime() + 7 * 3_600_000);
    db.seed(HEALTH, { ...health(), sweepAt: ago(5, later) });
    await runSecurityWatchdog(later);
    expect(reports()).toHaveLength(1);
    db.seed(HEALTH, { ...health(), pushFailedAt: ago(1, later) });
    await runSecurityWatchdog(later);
    expect(reports()).toHaveLength(2);
  });

  it('holds a newer failure back until the 6 h window of the last report has passed', async () => {
    db.seed(HEALTH, { sweepAt: ago(5), pushFailedAt: ago(3) });
    await runSecurityWatchdog(NOW);
    const soon = new Date(NOW.getTime() + 2 * 3_600_000);
    db.seed(HEALTH, { ...health(), sweepAt: ago(5, soon), pushFailedAt: ago(1, soon) });
    await runSecurityWatchdog(soon);
    expect(reports()).toHaveLength(1);
  });

  it('still checks it when the doc has no sweepAt', async () => {
    db.seed(HEALTH, { pushFailedAt: ago(3) });
    await runSecurityWatchdog(NOW);
    expect(reports()).toHaveLength(1);
    expect(events()[0].rules).toEqual(['pushFailed']);
  });
});

describe('runSecurityWatchdog: overload', () => {
  it('reports a truncated read loudly, also when the last run was complete again, and each only once', async () => {
    db.seed(HEALTH, { sweepAt: ago(5), sweepError: '', truncatedAt: ago(25) });
    await runSecurityWatchdog(NOW);
    expect(events()).toEqual([expect.objectContaining({ type: 'detectionDown', tenants: ['system'], rules: ['overload'], score: 90 })]);
    expect(pushMock.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ rules: ['overload'] }));
    expect(reports()).toEqual([expect.objectContaining({
      level: 'error', tags: { finding: 'overload' }, fingerprint: ['securityWatchdog', 'overload'], extra: { truncatedAgeMinutes: 25 },
    })]);
    const later = new Date(NOW.getTime() + 7 * 3_600_000);
    db.seed(HEALTH, { ...health(), sweepAt: ago(5, later) });
    await runSecurityWatchdog(later);
    expect(reports()).toHaveLength(1);
    db.seed(HEALTH, { ...health(), truncatedAt: ago(5, later) });
    await runSecurityWatchdog(later);
    expect(reports()).toHaveLength(2);
  });

  it('holds a newer one back until the window has passed', async () => {
    db.seed(HEALTH, { sweepAt: ago(5), truncatedAt: ago(5) });
    await runSecurityWatchdog(NOW);
    const soon = new Date(NOW.getTime() + 6 * 3_600_000);
    db.seed(HEALTH, { ...health(), sweepAt: ago(5, soon), truncatedAt: ago(5, soon) });
    await runSecurityWatchdog(soon);
    expect(reports()).toHaveLength(1);
  });

  it('frees the window, and the truncation seen, when the event cannot be raised', async () => {
    db.seed(HEALTH, { sweepAt: ago(5), truncatedAt: ago(5) });
    eventsMock.raise.mockRejectedValueOnce(new Error('x'));
    await expect(runSecurityWatchdog(NOW)).rejects.toBeDefined();
    const next = new Date(NOW.getTime() + 15 * 60_000);
    await runSecurityWatchdog(next);
    expect(events().map((e) => e.rules)).toEqual([['overload']]);
  });
});

describe('runSecurityWatchdog: failures', () => {
  const down = Object.assign(new Error('nope for a@b.ch'), { code: 'unavailable' });
  const both = { sweepAt: ago(31), pushFailedAt: ago(3) };

  it('a finding that cannot be claimed goes to Sentry with its code, and does not stop the next', async () => {
    db.seed(HEALTH, both);
    vi.spyOn(db, 'runTransaction').mockRejectedValueOnce(down);
    await expect(runSecurityWatchdog(NOW)).rejects.toBe(down);
    expect(reports().map((r) => r.tags)).toEqual([{ finding: 'sweepDown', code: 'unavailable' }, { finding: 'pushFailed' }]);
    expect(events().map((e) => e.rules)).toEqual([['pushFailed']]);
    expect(JSON.stringify([reports(), log.error.mock.calls])).not.toContain('a@b.ch');
  });

  it('Sentry failing on top of it does not stop the next finding either', async () => {
    db.seed(HEALTH, both);
    vi.spyOn(db, 'runTransaction').mockRejectedValueOnce(down);
    sentry.report.mockRejectedValueOnce(new Error('sentry down'));
    await expect(runSecurityWatchdog(NOW)).rejects.toBe(down);
    expect(events().map((e) => e.rules)).toEqual([['pushFailed']]);
  });

  it('a finding whose event cannot be raised does not stop the next', async () => {
    db.seed(HEALTH, both);
    eventsMock.raise.mockRejectedValueOnce(down);
    await expect(runSecurityWatchdog(NOW)).rejects.toBe(down);
    expect(events().map((e) => e.rules)).toEqual([['pushFailed']]);
    expect(reports().map((r) => r.tags?.['finding'])).toEqual(['sweepDown', 'pushFailed']);
  });

  it('does not free a window that another run claimed meanwhile', async () => {
    db.seed(HEALTH, { sweepAt: ago(31) });
    const foreign = ago(-1);
    eventsMock.raise.mockImplementationOnce(async () => {
      db.tamper(HEALTH, { reported: { sweepDown: foreign } });
      throw down;
    });
    await expect(runSecurityWatchdog(NOW)).rejects.toBe(down);
    expect(health()?.['reported']).toEqual({ sweepDown: foreign });
  });
});

describe('runSecurityWatchdog: sweepError', () => {
  it('reports a sweep error while sweepAt is fresh to Sentry only, as a warning with step and code', async () => {
    db.seed(HEALTH, { sweepAt: ago(5), sweepError: 'bursts: unavailable; signInLog: truncated' });
    await runSecurityWatchdog(NOW);
    expect(events()).toHaveLength(0);
    expect(pushMock.notify).not.toHaveBeenCalled();
    expect(reports()).toHaveLength(1);
    expect(reports()[0]).toMatchObject({
      level: 'warning', tags: { finding: 'sweepError' }, fingerprint: ['securityWatchdog', 'sweepError'],
      extra: { sweepError: 'bursts: unavailable; signInLog: truncated' },
    });
    const next = new Date(NOW.getTime() + 30 * 60_000);
    db.seed(HEALTH, { ...health(), sweepAt: ago(5, next) });
    await runSecurityWatchdog(next);
    expect(reports()).toHaveLength(1);
  });

  it('is silent for an empty sweepError, and for a stale sweepAt (sweepDown covers that)', async () => {
    db.seed(HEALTH, { sweepAt: ago(5), sweepError: '' });
    await runSecurityWatchdog(NOW);
    expect(reports()).toHaveLength(0);
    db.seed(HEALTH, { sweepAt: ago(60), sweepError: 'bursts: boom' });
    await runSecurityWatchdog(NOW);
    expect(reports().map((r) => r.tags?.['finding'])).toEqual(['sweepDown']);
  });
});

describe('runSecurityWatchdog: auditDown', () => {
  const alive = { sweepAt: ago(5), sweepError: '', heartbeatAt: ago(5), heartbeatFrom: ago(600) };
  beforeEach(() => vi.stubEnv('SECURITY_CANARY_BUCKET', 'decoy'));

  it('raises detectionDown and pushes when the last entry is 31 minutes old although the sweep runs', async () => {
    db.seed(HEALTH, { ...alive, auditAt: ago(31) });
    await runSecurityWatchdog(NOW);
    expect(events()).toEqual([expect.objectContaining({ type: 'detectionDown', rules: ['auditDown'] })]);
    expect(pushMock.notify).toHaveBeenCalledTimes(1);
    expect(reports()).toEqual([expect.objectContaining({ level: 'error', tags: { finding: 'auditDown' }, extra: { auditAgeMinutes: 31 } })]);
  });

  it.each<[string, Record<string, unknown>]>([
    ['the last entry is 29 minutes old', { ...alive, auditAt: ago(29) }],
    ['no entry ever arrived', alive],
    ['the heartbeats only just started again', { ...alive, heartbeatFrom: ago(20), auditAt: ago(300) }],
    ['no heartbeat was ever sent', { sweepAt: ago(5), auditAt: ago(300) }],
  ])('is silent when %s', async (_n, seed) => {
    db.seed(HEALTH, seed);
    await runSecurityWatchdog(NOW);
    expect(events()).toEqual([]);
    expect(sentry.report).not.toHaveBeenCalled();
  });

  it('is silent without a canary bucket', async () => {
    vi.stubEnv('SECURITY_CANARY_BUCKET', '');
    db.seed(HEALTH, { ...alive, auditAt: ago(300) });
    await runSecurityWatchdog(NOW);
    expect(events()).toEqual([]);
  });

  it('a stopped sweep is reported as that only', async () => {
    db.seed(HEALTH, { ...alive, sweepAt: ago(60), auditAt: ago(60) });
    await runSecurityWatchdog(NOW);
    expect(events().map((e) => e.rules)).toEqual([['sweepDown']]);
  });
});
