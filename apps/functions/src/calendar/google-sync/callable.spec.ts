import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallableRequest } from 'firebase-functions/v2/https';
import { FakeFirestore } from '../../security/testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { TokenRevokedError } from '../../external-doc/gdrive-client';
import { pendingGrantId, takePendingGrant } from '../../external-doc/pending-grant';
import { verifyState } from '../../external-doc/signing';
import { openToken, sealToken } from '../../external-doc/token-crypto';
import {
  CALSYNC_ERROR, connectFinish, connectStart, disconnect, disconnectSync, makeCalendarSyncOps, syncNow, type CalendarSyncDeps,
} from './callable';
import { otherGrantInUse } from './grant-use';
import { PushDeps, syncAll } from './push';
import { SyncBusyError } from './store';

const TOKEN_KEY = Buffer.alloc(32, 7).toString('base64');
const SIGNING_KEY = Buffer.alloc(32, 9).toString('base64');
const SYNC = 'u1_t1';
const CODE = 'C'.repeat(43);
const GRANT = pendingGrantId(`calsync:${CODE}`);
const NOW = Date.UTC(2027, 0, 5, 12);
const ORIGIN = 'https://app.example.org';
const caller = { uid: 'u1', tenantId: 't1', personKey: 'p1' };

let db: FakeFirestore;
/** calendar id → title */
let calendars: Map<string, string>;
let log: string[];
let revoked: string[];
let deps: CalendarSyncDeps;
let pushDeps: PushDeps;
let created: number;

const sealed = (token: string) => sealToken(token, TOKEN_KEY, `calsync_${SYNC}`);
const syncDoc = () => db.dump(`calendar-syncs/${SYNC}`);
const tokenDoc = () => db.dump(`provider-tokens/calsync_${SYNC}`);
const stateDoc = () => db.dump(`_calendarSyncState/${SYNC}`);

function connected(email = 'anna@example.com') {
  db.seed(`calendar-syncs/${SYNC}`, { tenants: ['t1'], personKey: 'p1', accountEmail: email, state: 'active', syncedAt: '', error: '' });
  db.seed(`provider-tokens/calsync_${SYNC}`, { sealed: sealed('old-refresh') });
  db.seed(`_calendarSyncState/${SYNC}`, { calendarId: 'old-cal' });
  db.seed(`_calendarSyncState/${SYNC}/events/e1`, { hash: 'h' });
  calendars.set('old-cal', 'Kring – Verein');
}

function grant(patch: object = {}) {
  db.seed(`provider-tokens/${GRANT}`, {
    sealed: sealed('new-refresh'), connectionKey: SYNC, uid: 'u1', tenantId: 't1', email: 'anna@example.com', scopes: [], expiresAt: NOW + 60_000, ...patch,
  });
}

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  calendars = new Map();
  log = [];
  revoked = [];
  created = 0;
  db.seed('app-config/t1', { appName: 'Verein', appDomain: 'example.org', enabledFeatures: ['calevent', 'calendarsync'] });
  db.seed('users/u1', { tenants: ['t1'], personKey: 'p1' });
  db.seed('persons/p1', { tenants: ['t1'] });
  pushDeps = {
    now: () => NOW,
    sleep: async () => undefined,
    secrets: () => ({ clientId: 'cid', clientSecret: 'cs', tokenKey: TOKEN_KEY }),
    google: {
      refreshAccess: async (token) => `access-${token}`,
      createCalendar: async (_t, title) => { const id = `cal-${++created}`; calendars.set(id, title); log.push(`create:${id}`); return id; },
      getCalendar: async (_t, id) => calendars.has(id),
      insertEvent: async () => 'ok',
      patchEvent: async () => 'ok',
      deleteEvent: async () => undefined,
    },
    appUrl: async () => ORIGIN,
    notify: async () => undefined,
  };
  deps = {
    now: () => NOW,
    secrets: () => ({ clientId: 'cid', clientSecret: 'cs', tokenKey: TOKEN_KEY, signingKey: SIGNING_KEY }),
    readUser: async (uid) => db.dump(`users/${uid}`) as { tenants: string[]; personKey: string } | undefined,
    readAppConfig: async (tenantId) => ({ appDomain: 'example.org', enabledFeatures: (db.dump(`app-config/${tenantId}`)?.['enabledFeatures'] ?? []) as string[] }),
    isEmulator: () => false,
    redirectUri: () => 'https://fn/calendarSyncOauth',
    newNonce: () => 'n',
    takePendingGrant,
    refreshAccess: vi.fn(async (token: string) => `access-${token}`),
    deleteCalendar: vi.fn(async (access: string, id: string) => { log.push(`delete:${id}:${access}`); calendars.delete(id); }),
    revokeToken: async (t) => { revoked.push(t); },
    otherGrantInUse,
    syncAll: (syncId) => syncAll(syncId, pushDeps),
  };
});

const request = (data: object, token: object = {}) => ({ data, auth: { uid: 'u1', token }, app: {} }) as unknown as CallableRequest;

describe('router', () => {
  it('refuses a call without App Check, without a login and from an impersonation session', async () => {
    const ops = makeCalendarSyncOps(deps);
    const data = { returnOrigin: ORIGIN };
    for (const name of ['connectStart', 'connectFinish', 'syncNow', 'disconnect']) {
      await expect(ops[name]({ data, auth: { uid: 'u1', token: {} } } as unknown as CallableRequest)).rejects.toMatchObject({ code: 'failed-precondition' });
      await expect(ops[name]({ data, app: {} } as unknown as CallableRequest)).rejects.toMatchObject({ code: 'unauthenticated' });
      await expect(ops[name](request(data, { impersonatedBy: 'admin' }))).rejects.toMatchObject({ code: 'permission-denied' });
    }
    await expect(ops['connectStart'](request(data))).resolves.toHaveProperty('url');
  });
});

describe('connectStart', () => {
  it('returns the consent URL with a state signed by the calendar key, bound to caller and origin', async () => {
    const { url } = await connectStart(caller, { returnOrigin: ORIGIN }, deps);
    const u = new URL(url);
    expect(u.searchParams.get('redirect_uri')).toBe('https://fn/calendarSyncOauth');
    expect(verifyState(u.searchParams.get('state') ?? '', SIGNING_KEY, NOW)).toEqual({ uid: 'u1', tenantId: 't1', returnOrigin: ORIGIN, exp: NOW + 10 * 60_000, nonce: 'n' });
  });
  it.each(['https://evil.example', `${ORIGIN}/`, 42])('refuses return origin %j', async (origin) => {
    await expect(connectStart(caller, { returnOrigin: origin }, deps)).rejects.toMatchObject({ code: 'invalid-argument', message: CALSYNC_ERROR.notAllowed });
  });
  it.each([[['calevent']], [undefined]])('refuses a tenant whose enabledFeatures are %j', async (enabledFeatures) => {
    db.seed('app-config/t1', enabledFeatures ? { enabledFeatures } : {});
    await expect(connectStart(caller, { returnOrigin: ORIGIN }, deps)).rejects.toMatchObject({ code: 'permission-denied', message: CALSYNC_ERROR.notAllowed });
  });
});

describe('connectFinish', () => {
  it('writes token and sync doc, creates the calendar and fills it; the code works once', async () => {
    grant();
    expect(await connectFinish(caller, { grant: CODE }, deps)).toEqual({ ok: true });
    expect(openToken(tokenDoc()?.['sealed'] as string, TOKEN_KEY, `calsync_${SYNC}`)).toBe('new-refresh');
    expect(syncDoc()).toMatchObject({ tenants: ['t1'], personKey: 'p1', accountEmail: 'anna@example.com', state: 'active', error: '' });
    expect(Object.keys(syncDoc() ?? {}).sort()).toEqual(['accountEmail', 'error', 'personKey', 'state', 'syncedAt', 'tenants']);
    expect([...calendars.values()]).toEqual(['Kring – Verein']);
    expect(stateDoc()).toMatchObject({ calendarId: 'cal-1' });
    expect(db.dump(`provider-tokens/${GRANT}`)).toBeUndefined();
    await expect(connectFinish(caller, { grant: CODE }, deps)).rejects.toMatchObject({ message: CALSYNC_ERROR.grantInvalid });
  });

  it('cannot consume an externalDoc grant', async () => {
    db.seed(`provider-tokens/${pendingGrantId(CODE)}`, { uid: 'u1', tenantId: 't1', expiresAt: NOW + 1 });
    await expect(connectFinish(caller, { grant: CODE }, deps)).rejects.toMatchObject({ code: 'permission-denied' });
    expect(db.dump(`provider-tokens/${pendingGrantId(CODE)}`)).toBeDefined();
  });

  it.each([{ uid: 'attacker' }, { tenantId: 't2' }])('refuses a foreign grant %j and revokes it', async (patch) => {
    grant(patch);
    await expect(connectFinish(caller, { grant: CODE }, deps)).rejects.toMatchObject({ code: 'permission-denied', message: CALSYNC_ERROR.grantInvalid });
    expect(syncDoc()).toBeUndefined();
    expect(tokenDoc()).toBeUndefined();
  });

  it('revokes a foreign grant only when nobody uses the account', async () => {
    grant({ uid: 'attacker', sealed: sealToken('foreign', TOKEN_KEY, `calsync_${SYNC}`) });
    await expect(connectFinish(caller, { grant: CODE }, deps)).rejects.toBeDefined();
    expect(revoked).toEqual(['foreign']);
    db.seed('provider-connections/c1', { accountEmail: 'anna@example.com', status: 'active' });
    grant({ uid: 'attacker' });
    await expect(connectFinish(caller, { grant: CODE }, deps)).rejects.toBeDefined();
    expect(revoked).toEqual(['foreign']);
  });

  it('refuses an expired grant and a malformed code', async () => {
    grant({ expiresAt: NOW - 1 });
    await expect(connectFinish(caller, { grant: CODE }, deps)).rejects.toMatchObject({ message: CALSYNC_ERROR.grantInvalid });
    expect(syncDoc()).toBeUndefined();
    await expect(connectFinish(caller, { grant: 'short' }, deps)).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('deletes the old calendar first; the same account is not revoked', async () => {
    connected();
    grant();
    await connectFinish(caller, { grant: CODE }, deps);
    expect(log).toEqual(['delete:old-cal:access-old-refresh', 'create:cal-1']);
    expect(db.dump(`_calendarSyncState/${SYNC}/events/e1`)).toBeUndefined();
    expect(revoked).toEqual([]);
  });

  it('revokes the old grant when another account is connected', async () => {
    connected('old@example.com');
    grant();
    await connectFinish(caller, { grant: CODE }, deps);
    expect(revoked).toEqual(['old-refresh']);
    expect(syncDoc()).toMatchObject({ accountEmail: 'anna@example.com' });
  });

  it('refuses when the feature block is off, and keeps the grant', async () => {
    db.seed('app-config/t1', { enabledFeatures: ['calevent'] });
    grant();
    await expect(connectFinish(caller, { grant: CODE }, deps)).rejects.toMatchObject({ code: 'permission-denied', message: CALSYNC_ERROR.notAllowed });
    expect(db.dump(`provider-tokens/${GRANT}`)).toBeDefined();
    expect(syncDoc()).toBeUndefined();
  });

  it('leaves the grant usable while the sync is busy', async () => {
    grant();
    vi.useFakeTimers();
    try {
      db.seed(`_calendarSyncState/${SYNC}`, { lockOwner: 'other', lockedUntil: Date.now() + 120_000 });
      const result = expect(connectFinish(caller, { grant: CODE }, deps)).rejects.toMatchObject({ code: 'aborted', message: CALSYNC_ERROR.busy });
      await vi.advanceTimersByTimeAsync(46_000);
      await result;
    } finally {
      vi.useRealTimers();
    }
    expect(db.dump(`provider-tokens/${GRANT}`)).toBeDefined();
    expect(syncDoc()).toBeUndefined();
  });

  it('keeps the connection when the first run fails', async () => {
    grant();
    pushDeps.google.createCalendar = async () => { throw new Error('google calendar create failed: 500'); };
    expect(await connectFinish(caller, { grant: CODE }, deps)).toEqual({ ok: true });
    expect(syncDoc()).toMatchObject({ state: 'error' });
  });
});

describe('syncNow', () => {
  it('runs the full sync of the caller', async () => {
    connected();
    deps.syncAll = vi.fn(async () => ({ written: 2, removed: 1 }));
    expect(await syncNow(caller, {}, deps)).toEqual({ written: 2, removed: 1 });
    expect(deps.syncAll).toHaveBeenCalledWith(SYNC);
  });
  it('refuses without a connection and reports a busy or failed run as a key', async () => {
    await expect(syncNow(caller, {}, deps)).rejects.toMatchObject({ code: 'failed-precondition', message: CALSYNC_ERROR.reconnect });
    connected();
    deps.syncAll = async () => { throw new SyncBusyError(); };
    await expect(syncNow(caller, {}, deps)).rejects.toMatchObject({ code: 'aborted', message: CALSYNC_ERROR.busy });
    deps.syncAll = async () => { throw new Error('boom'); };
    await expect(syncNow(caller, {}, deps)).rejects.toMatchObject({ code: 'internal', message: CALSYNC_ERROR.failed });
  });
});

describe('syncNow gates', () => {
  it('refuses when the feature block is off', async () => {
    connected();
    db.seed('app-config/t1', { enabledFeatures: ['calevent'] });
    deps.syncAll = vi.fn(async () => ({ written: 0, removed: 0 }));
    await expect(syncNow(caller, {}, deps)).rejects.toMatchObject({ code: 'permission-denied', message: CALSYNC_ERROR.notAllowed });
    expect(deps.syncAll).not.toHaveBeenCalled();
    expect(await disconnect(caller, {}, deps)).toEqual({ ok: true });
  });

  it('answers reconnect when the run finds the access revoked', async () => {
    connected();
    pushDeps.google.refreshAccess = async () => { throw new TokenRevokedError(); };
    await expect(syncNow(caller, {}, deps)).rejects.toMatchObject({ code: 'failed-precondition', message: CALSYNC_ERROR.reconnect });
    expect(syncDoc()).toMatchObject({ state: 'revoked' });
  });
});

describe('connectFinish eligibility', () => {
  it('refuses a caller who may not sync, leaving the grant and writing nothing', async () => {
    db.seed('users/u1', { tenants: ['t1'], personKey: 'p1', isArchived: true });
    grant();
    await expect(connectFinish(caller, { grant: CODE }, deps)).rejects.toMatchObject({ code: 'permission-denied', message: CALSYNC_ERROR.notAllowed });
    expect(db.dump(`provider-tokens/${GRANT}`)).toBeDefined();
    expect(syncDoc()).toBeUndefined();
    expect(tokenDoc()).toBeUndefined();
    expect(stateDoc()).toBeUndefined();
  });
});

describe('syncNow eligibility', () => {
  it.each([
    ['the user is archived', () => db.seed('users/u1', { tenants: ['t1'], personKey: 'p1', isArchived: true })],
    ['the sync belongs to another person', () => db.seed('users/u1', { tenants: ['t1'], personKey: 'p2' })],
    ['the person is archived', () => db.seed('persons/p1', { tenants: ['t1'], isArchived: true })],
    ['the person is not in the club', () => db.seed('persons/p1', { tenants: ['other'] })],
  ])('refuses when %s', async (_label, change) => {
    connected();
    change();
    deps.syncAll = vi.fn(async () => ({ written: 0, removed: 0 }));
    await expect(syncNow(caller, {}, deps)).rejects.toMatchObject({ code: 'permission-denied', message: CALSYNC_ERROR.notAllowed });
    expect(deps.syncAll).not.toHaveBeenCalled();
  });
});

describe('disconnectSync', () => {
  const gone = () => {
    expect(syncDoc()).toBeUndefined();
    expect(tokenDoc()).toBeUndefined();
    expect(stateDoc()).toBeUndefined();
    expect(db.dump(`_calendarSyncState/${SYNC}/events/e1`)).toBeUndefined();
  };

  it('deletes the calendar, revokes the grant and removes all local data, also twice', async () => {
    connected();
    expect(await disconnect(caller, {}, deps)).toEqual({ ok: true });
    expect(log).toEqual(['delete:old-cal:access-old-refresh']);
    expect(revoked).toEqual(['old-refresh']);
    gone();
    await disconnectSync(SYNC, undefined, deps);
    gone();
    expect(revoked).toEqual(['old-refresh']);
  });

  it('throws SyncBusyError and deletes nothing while another run holds the sync', async () => {
    connected();
    vi.useFakeTimers();
    try {
      db.seed(`_calendarSyncState/${SYNC}`, { calendarId: 'old-cal', lockOwner: 'other', lockedUntil: Date.now() + 120_000 });
      const result = expect(disconnectSync(SYNC, undefined, deps)).rejects.toBeInstanceOf(SyncBusyError);
      await vi.advanceTimersByTimeAsync(46_000);
      await result;
    } finally {
      vi.useRealTimers();
    }
    expect(syncDoc()).toBeDefined();
    expect(tokenDoc()).toBeDefined();
    expect(stateDoc()).toMatchObject({ calendarId: 'old-cal' });
    expect(db.dump(`_calendarSyncState/${SYNC}/events/e1`)).toBeDefined();
    expect(log).toEqual([]);
    expect(revoked).toEqual([]);
  });

  it('removes the local data when Google fails', async () => {
    connected();
    deps.refreshAccess = async () => { throw new Error('google down'); };
    deps.revokeToken = async () => { throw new Error('google down'); };
    await disconnectSync(SYNC, undefined, deps);
    gone();
  });

  it('works when the sync doc is already gone', async () => {
    connected();
    db.remove(`calendar-syncs/${SYNC}`);
    await disconnectSync(SYNC, 'anna@example.com', deps);
    expect(log).toEqual(['delete:old-cal:access-old-refresh']);
    expect(revoked).toEqual(['old-refresh']);
    gone();
  });

  it('does not revoke when the account of a deleted sync is unknown', async () => {
    connected();
    db.remove(`calendar-syncs/${SYNC}`);
    await disconnectSync(SYNC, undefined, deps);
    expect(revoked).toEqual([]);
    gone();
  });

  it('keeps a grant that Drive or another club uses', async () => {
    connected();
    db.seed('calendar-syncs/u1_t2', { accountEmail: 'anna@example.com', state: 'active' });
    await disconnectSync(SYNC, undefined, deps);
    expect(revoked).toEqual([]);
    gone();
  });
});
