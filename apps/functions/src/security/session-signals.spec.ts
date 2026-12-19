import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SecurityCountersCollection, SessionCollection } from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import { FakeFirestore } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => dbRef.current }));

const authMock = vi.hoisted(() => ({ getUser: vi.fn() }));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => authMock }));

const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: log }));

vi.mock('./operator-push', () => ({ notifyOperators: vi.fn() }));

import { counterId } from './counters';
import { SUBJECT_DATA_MAP } from '../privacy/subject-data-map';
import { accountSignals, allowedCountriesIn, DORMANT_UNUSED_MS } from './session-signals';

const NOW = new Date('2026-12-14T10:15:00.000Z');
const RESET_AT = '2026-12-14T10:05:20.000Z';
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * DAY);
const minutesLater = (minutes: number): Date => new Date(NOW.getTime() + minutes * 60_000);

let db: FakeFirestore;
beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  log.warn.mockReset();
  seedAccount(365);
});
afterEach(() => { vi.restoreAllMocks(); });

/** The Auth record of an account of that age whose tokens are valid after RESET_AT. */
function seedAccount(ageInDays: number): void {
  authMock.getUser.mockReset().mockResolvedValue({
    tokensValidAfterTime: new Date(RESET_AT).toUTCString(), metadata: { creationTime: daysAgo(ageInDays).toUTCString() },
  });
}

/** Counts a reset request of u1 at each of the times (ISO UTC). */
function seedResetRequests(...times: string[]): void {
  for (const at of times) {
    const hour = at.slice(0, 13).replace(/[-T]/g, '');
    db.write(`${SecurityCountersCollection}/${counterId('resetRequested', 'account', 'u1', hour)}`, { m: { [at.slice(14, 16)]: 1 } }, true);
  }
}

const seedSession = (key: string, startedAt: Date, lastSeenAt: Date, userKey = 'u1'): void =>
  db.seed(`${SessionCollection}/${key}`, { userKey, startedAt: zurichStoreDateTime(startedAt), lastSeenAt: zurichStoreDateTime(lastSeenAt) });

/** Makes every access to one collection fail. */
function failCollection(name: string): void {
  const collection = db.collection.bind(db);
  vi.spyOn(db, 'collection').mockImplementation((path) => {
    if (path === name) throw Object.assign(new Error('u1 anna@example.ch'), { code: 'unavailable' });
    return collection(path);
  });
}

const signals = () => accountSignals('u1', 'own', NOW);

describe('accountSignals: passwordResetAt', () => {
  it('is tokensValidAfterTime when a reset was requested in the 3 hours before it', async () => {
    seedResetRequests('2026-12-14T07:06:00.000Z');
    expect((await signals()).passwordResetAt).toBe(RESET_AT);
  });

  it('is null when the request is older than 3 hours', async () => {
    seedResetRequests('2026-12-14T07:04:00.000Z');
    expect((await signals()).passwordResetAt).toBeNull();
  });

  it('is null for a forced logout without a reset request', async () => {
    expect((await signals()).passwordResetAt).toBeNull();
  });

  it('is null when a reset was requested only after the forced logout', async () => {
    seedResetRequests('2026-12-14T10:07:00.000Z');
    expect((await signals()).passwordResetAt).toBeNull();
  });

  it('a request made after the reset does not hide it', async () => {
    seedResetRequests('2026-12-14T10:01:00.000Z', '2026-12-14T10:07:00.000Z');
    expect((await signals()).passwordResetAt).toBe(RESET_AT);
  });
});

describe('accountSignals: when the reset requests are read', () => {
  /** Signals at `now` after a requested reset at RESET_AT, and whether the counters were read for them. */
  async function at(now: string): Promise<{ passwordResetAt: string | null; hasRead: boolean }> {
    seedResetRequests('2026-12-14T10:01:00.000Z');
    const collection = vi.spyOn(db, 'collection');
    const { passwordResetAt } = await accountSignals('u1', 'own', new Date(now));
    return { passwordResetAt, hasRead: collection.mock.calls.some(([path]) => path === SecurityCountersCollection) };
  }

  it('reads them up to 60 min after the tokens became valid', async () => {
    expect(await at('2026-12-14T11:05:20.000Z')).toEqual({ passwordResetAt: RESET_AT, hasRead: true });
  });

  it.each([['an older reset', '2026-12-14T11:05:21.000Z'], ['a reset after now', '2026-12-14T10:05:19.000Z']])('reads none for %s', async (_name, now) => {
    expect(await at(now)).toEqual({ passwordResetAt: null, hasRead: false });
  });
});

describe('accountSignals: isDormant', () => {
  it('is true for an old account without another session in 90 days', async () => {
    seedSession('own', daysAgo(1), NOW);
    seedSession('old', daysAgo(110), daysAgo(100));
    seedSession('someoneElse', daysAgo(20), daysAgo(10), 'u2');
    expect((await signals()).isDormant).toBe(true);
  });

  it('is false with another session in 90 days', async () => {
    seedSession('other', daysAgo(85), daysAgo(80));
    expect((await signals()).isDormant).toBe(false);
  });

  it('is never true for an account younger than 180 days', async () => {
    seedAccount(100);
    expect((await signals()).isDormant).toBe(false);
    seedAccount(179);
    expect((await signals()).isDormant).toBe(false);
    seedAccount(180);
    expect((await signals()).isDormant).toBe(true);
  });

  it('looks back no further than the sessions are kept', () => {
    const months = SUBJECT_DATA_MAP.find((e) => e.collection === SessionCollection)?.retention?.months;
    expect(months).toBeTypeOf('number');
    expect(DORMANT_UNUSED_MS / DAY).toBeLessThanOrEqual(Number(months) * 30);
  });

  it('sessions started after now do not hide it', async () => {
    seedSession('later', minutesLater(1), minutesLater(2));
    expect((await signals()).isDormant).toBe(true);
  });

  it('sees an earlier session among many later ones', async () => {
    for (let i = 1; i <= 6; i++) seedSession(`a${i}`, minutesLater(i), minutesLater(i));
    seedSession('z', daysAgo(30), daysAgo(20));
    expect((await signals()).isDormant).toBe(false);
  });
});

describe('accountSignals: failures', () => {
  const expectCodeOnly = (code: string): void => {
    const logged = JSON.stringify(log.warn.mock.calls);
    expect(logged).toContain(`(${code})`);
    expect(logged).not.toMatch(/u1|anna/);
  };

  it('gives null and false when the Auth lookup fails', async () => {
    seedResetRequests('2026-12-14T10:01:00.000Z');
    authMock.getUser.mockRejectedValue(Object.assign(new Error('u1 anna@example.ch'), { code: 'auth/internal-error' }));
    expect(await signals()).toEqual({ passwordResetAt: null, isDormant: false });
    expectCodeOnly('auth/internal-error');
  });

  it('still tells the dormant account when the reset requests cannot be read', async () => {
    failCollection(SecurityCountersCollection);
    expect(await signals()).toEqual({ passwordResetAt: null, isDormant: true });
    expectCodeOnly('unavailable');
  });

  it('still tells the reset when the sessions cannot be read', async () => {
    seedResetRequests('2026-12-14T10:01:00.000Z');
    failCollection(SessionCollection);
    expect(await signals()).toEqual({ passwordResetAt: RESET_AT, isDormant: false });
    expectCodeOnly('unavailable');
  });
});

describe('accountSignals: a given Auth record', () => {
  it('is used instead of a lookup', async () => {
    seedResetRequests('2026-12-14T10:01:00.000Z');
    const record = await authMock.getUser('u1');
    authMock.getUser.mockClear();
    expect(await accountSignals('u1', 'own', NOW, record)).toEqual({ passwordResetAt: RESET_AT, isDormant: true });
    expect(authMock.getUser).not.toHaveBeenCalled();
  });
});

describe('allowedCountriesIn', () => {
  const of = (allowedCountries: unknown) => allowedCountriesIn({ allowedCountries } as never);

  it('trims and upper-cases the entries', () => {
    expect(of(['ch', ' De ', 'FR'])).toEqual(['CH', 'DE', 'FR']);
  });
  it('drops what is not two letters', () => {
    expect(of(['CH', 'Schweiz', 'C1', '', null, 41])).toEqual(['CH']);
  });
  it('takes the default when nothing valid remains', () => {
    const standard = allowedCountriesIn(undefined);
    expect(standard).toContain('CH');
    for (const useless of [[], ['Schweiz'], 'CH', null]) expect(of(useless)).toEqual(standard);
  });
});
