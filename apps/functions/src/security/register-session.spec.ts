import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AppConfigCollection, KnownNetworksCollection, SecurityActivityCollection, SecurityCountersCollection, SecurityEventCollection, SessionCollection,
  TripCollection, UserCollection,
} from '@okr/shared-models';
import type { SecurityActivityModel, SecurityEventModel, SessionModel } from '@okr/shared-models';
import { FakeFirestore } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => dbRef.current }));

const geoMock = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('./geo', () => ({
  EMPTY_GEO: { country: '', asn: 0, asnOrg: '' },
  clientIpOf: () => '203.0.113.5',
  geoLookup: (ip: string) => geoMock.lookup(ip),
}));

const authMock = vi.hoisted(() => ({ getUser: vi.fn() }));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => authMock }));

const pushMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock('./operator-push', () => ({ notifyOperators: (e: SecurityEventModel) => pushMock.notify(e) }));

import { counterId } from './counters';
import { handleRegisterSession, zurichStoreDateTimeToIso } from './register-session';
import type { RegisterSessionCall, RegisterSessionRequest } from './register-session';

const CH = { country: 'CH', asn: 3303, asnOrg: 'Swisscom' };
const US = { country: 'US', asn: 7922, asnOrg: 'Comcast' };
const DE = { country: 'DE', asn: 3320, asnOrg: 'Deutsche Telekom' };

let db: FakeFirestore;
beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T10:15:00.000Z')); // 11:15 in Zurich
  geoMock.lookup.mockReset().mockResolvedValue(CH);
  pushMock.notify.mockReset().mockResolvedValue(true);
  authMock.getUser.mockReset().mockResolvedValue({
    tokensValidAfterTime: 'Tue, 01 Dec 2026 00:00:00 GMT', metadata: { creationTime: 'Tue, 01 Dec 2026 00:00:00 GMT' },
  });
  db.seed(`${AppConfigCollection}/scs`, { tenantId: 'scs' });
  db.seed(`${UserCollection}/u1`, { tenants: ['scs'], roles: { registered: true }, personKey: 'p1', loginEmail: 'anna@example.ch' });
});
afterEach(() => { vi.useRealTimers(); });

const request = (over: Partial<RegisterSessionRequest> = {}): RegisterSessionRequest => ({
  phase: 'start', tenantId: 'scs', browser: 'chrome', os: 'macos', platform: 'web', appVersion: '1.228.0', ...over,
});
/** auth_time of the test tokens: 2026-12-14 10:00 UTC, in seconds */
const SIGNED_IN_AT = Date.parse('2026-12-14T10:00:00.000Z') / 1000;
const call = (data: RegisterSessionRequest, uid?: string): RegisterSessionCall => ({
  data,
  auth: uid ? { uid, token: { email: 'anna@example.ch', auth_time: SIGNED_IN_AT } } : undefined,
  rawRequest: { headers: { 'user-agent': 'Mozilla/5.0 test' }, ip: '10.0.0.1' },
});

const session = (key: string): SessionModel => db.dump(`${SessionCollection}/${key}`) as unknown as SessionModel;
const activities = (): SecurityActivityModel[] =>
  db.ids(SecurityActivityCollection).map((id) => db.dump(`${SecurityActivityCollection}/${id}`) as unknown as SecurityActivityModel);
const events = (): SecurityEventModel[] =>
  db.ids(SecurityEventCollection).map((id) => db.dump(`${SecurityEventCollection}/${id}`) as unknown as SecurityEventModel);

describe('handleRegisterSession', () => {
  it('registerSession records an anonymous session without user rules', async () => {
    geoMock.lookup.mockResolvedValue(US);
    const { sessionKey } = await handleRegisterSession(call(request()));
    expect(session(sessionKey)).toMatchObject({
      tenants: ['scs'], isActive: true, userKey: '', userEmail: '', browser: 'chrome', os: 'macos', appVersion: '1.228.0',
      country: 'US', asn: 7922, index: 'chrome macos',
    });
    expect(session(sessionKey).startedAt).toMatch(/^\d{14}$/);
    expect(activities()).toEqual([expect.objectContaining({ type: 'sessionStart', uid: '', sessionKey, ip: '203.0.113.5', country: 'US', asn: 7922 })]);
    expect(events()).toEqual([]);
    expect(pushMock.notify).not.toHaveBeenCalled();
    expect(db.ids(KnownNetworksCollection)).toEqual([]);
  });

  it('start from US raises signInForeign and pushes', async () => {
    geoMock.lookup.mockResolvedValue(US);
    const { sessionKey } = await handleRegisterSession(call(request(), 'u1'));
    expect(session(sessionKey)).toMatchObject({ userKey: 'u1', userEmail: 'anna@example.ch', country: 'US', asn: 7922 });
    const [e] = events();
    expect(e).toMatchObject({ type: 'signInForeign', uid: 'u1', personKey: 'p1', country: 'US', asn: 7922, ip: '203.0.113.5', rules: ['foreign'], score: 60 });
    expect(pushMock.notify).toHaveBeenCalledTimes(1);
    expect(pushMock.notify.mock.calls[0][0]).toMatchObject({ okey: db.ids(SecurityEventCollection)[0], type: 'signInForeign' });
    expect(db.dump(`${KnownNetworksCollection}/u1`)).toMatchObject({ asns: [expect.objectContaining({ asn: 7922 })] });
  });

  it('heartbeat on the same ASN writes no activity', async () => {
    const { sessionKey } = await handleRegisterSession(call(request(), 'u1'));
    expect(activities()).toHaveLength(1);
    vi.setSystemTime(new Date('2026-12-14T10:20:00.000Z'));
    const r = await handleRegisterSession(call(request({ phase: 'heartbeat', sessionKey }), 'u1'));
    expect(r.sessionKey).toBe(sessionKey);
    expect(session(sessionKey).lastSeenAt).toBe('20261214112000');
    expect(activities()).toHaveLength(1);
    expect(db.ids(SessionCollection)).toHaveLength(1);
  });

  it('heartbeat on a new ASN updates country and records an activity', async () => {
    const { sessionKey } = await handleRegisterSession(call(request(), 'u1'));
    geoMock.lookup.mockResolvedValue(DE);
    vi.setSystemTime(new Date('2026-12-14T10:20:00.000Z'));
    await handleRegisterSession(call(request({ phase: 'heartbeat', sessionKey }), 'u1'));
    expect(session(sessionKey)).toMatchObject({ country: 'DE', asn: 3320 });
    expect(activities().map((a) => a.type).sort()).toEqual(['sessionHeartbeat', 'sessionStart']);
    // same session moved from CH to DE within 2 h: impossible travel
    expect(events().map((e) => e.type)).toContain('impossibleTravel');
  });

  it('a person in an open trip raises signInWhileRowing', async () => {
    db.seed(`${TripCollection}/t1`, {
      tenants: ['scs'], type: 'logbuch', state: 'open', isArchived: false, startDate: '20261214', startTime: '10:30',
      participants: [{ key: 'p1', name1: 'Anna', name2: 'Muster' }],
    });
    await handleRegisterSession(call(request(), 'u1'));
    const [e] = events();
    expect(e).toMatchObject({ type: 'signInWhileRowing', rules: ['rowing'], score: 40 });
    expect(pushMock.notify).toHaveBeenCalledTimes(1);
  });

  it('finds the person as cox of an open trip', async () => {
    db.seed(`${TripCollection}/t1`, {
      tenants: ['scs'], type: 'logbuch', state: 'open.rev', isArchived: false, startDate: '20261214', startTime: '1030',
      participants: [{ key: 'p9', name1: 'Beat', name2: 'Muster' }], cox: { key: 'p1', name1: 'Anna', name2: 'Muster' },
    });
    await handleRegisterSession(call(request(), 'u1'));
    expect(events().map((e) => e.type)).toEqual(['signInWhileRowing']);
  });

  it('another active session of the user in another country fires travel and parallel', async () => {
    db.seed(`${SessionCollection}/other`, { tenants: ['scs'], userKey: 'u1', isActive: true, lastSeenAt: '20261214111000', country: 'DE', asn: 3320 });
    await handleRegisterSession(call(request(), 'u1'));
    expect(events()).toEqual([expect.objectContaining({ type: 'impossibleTravel', rules: ['travel', 'parallel'] })]);
  });

  it.each([
    [{ registered: true }, 'unusualSession'],
    [{ registered: true, admin: true }, 'newDevicePrivileged'],
  ])('a new network and device alone: roles %o raise %s', async (roles, type) => {
    db.seed(`${UserCollection}/u1`, { tenants: ['scs'], roles, personKey: 'p1', loginEmail: 'anna@example.ch' });
    db.seed(`${KnownNetworksCollection}/u1`, {
      asns: [{ asn: 6730, firstSeen: '2026-12-13T10:00:00.000Z', lastSeen: '2026-12-13T10:00:00.000Z' }], devices: [{ device: 'safari|ios|web', firstSeen: '2026-12-13T10:00:00.000Z', lastSeen: '2026-12-13T10:00:00.000Z' }], countries: [],
    });
    await handleRegisterSession(call(request(), 'u1'));
    expect(events()).toEqual([expect.objectContaining({ type, rules: ['newNet', 'newDevice'] })]);
  });

  it("ignores another user's sessions", async () => {
    db.seed(`${SessionCollection}/other`, { tenants: ['scs'], userKey: 'u2', isActive: true, lastSeenAt: '20261214111000', country: 'DE', asn: 3320 });
    await handleRegisterSession(call(request(), 'u1'));
    expect(events()).toEqual([]);
  });

  it('a geo failure still returns the session key', async () => {
    geoMock.lookup.mockRejectedValue(new Error('mmdb broken'));
    const { sessionKey } = await handleRegisterSession(call(request(), 'u1'));
    expect(session(sessionKey)).toMatchObject({ userKey: 'u1', country: '', asn: 0 });
  });

  it('a detection failure still returns the session key', async () => {
    geoMock.lookup.mockResolvedValue(US);
    pushMock.notify.mockRejectedValue(new Error('fcm down'));
    const { sessionKey } = await handleRegisterSession(call(request(), 'u1'));
    expect(session(sessionKey)).toMatchObject({ userKey: 'u1', country: 'US' });
  });

  it('a heartbeat on a session of another user starts a fresh session', async () => {
    db.seed(`${SessionCollection}/foreign`, { tenants: ['scs'], userKey: 'u2', isActive: true, lastSeenAt: '20261214110000', country: 'CH', asn: 3303 });
    const { sessionKey } = await handleRegisterSession(call(request({ phase: 'heartbeat', sessionKey: 'foreign' }), 'u1'));
    expect(sessionKey).not.toBe('foreign');
    expect(session('foreign').lastSeenAt).toBe('20261214110000');
    expect(session(sessionKey)).toMatchObject({ userKey: 'u1' });
  });

  it('claims the anonymous session of the same tenant on the first signed-in heartbeat', async () => {
    const { sessionKey } = await handleRegisterSession(call(request()));
    const r = await handleRegisterSession(call(request({ phase: 'heartbeat', sessionKey }), 'u1'));
    expect(r.sessionKey).toBe(sessionKey);
    expect(session(sessionKey)).toMatchObject({ userKey: 'u1', userEmail: 'anna@example.ch', index: 'anna@example.ch chrome macos' });
    expect(activities()).toHaveLength(2);
    expect(db.ids(KnownNetworksCollection)).toEqual(['u1']);
  });

  it('a heartbeat after forceLogout does not reactivate the session', async () => {
    db.seed(`${SessionCollection}/ended`, {
      tenants: ['scs'], userKey: 'u1', isActive: false, endedBy: 'forceLogout', endedAt: '20261214111000', lastSeenAt: '20261214110500', country: 'CH', asn: 3303,
    });
    const { sessionKey } = await handleRegisterSession(call(request({ phase: 'heartbeat', sessionKey: 'ended' }), 'u1'));
    expect(sessionKey).not.toBe('ended');
    expect(session('ended')).toMatchObject({ isActive: false, endedBy: 'forceLogout', lastSeenAt: '20261214110500' });
    expect(session(sessionKey)).toMatchObject({ userKey: 'u1', isActive: true, endedBy: '' });
  });

  it('refuses a token signed in before the revocation', async () => {
    authMock.getUser.mockResolvedValue({ tokensValidAfterTime: new Date('2026-12-14T10:05:00.000Z').toUTCString() });
    await expect(handleRegisterSession(call(request({ phase: 'heartbeat', sessionKey: 'x' }), 'u1'))).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(authMock.getUser).toHaveBeenCalledWith('u1');
    expect(db.ids(SessionCollection)).toEqual([]);
  });

  it('refuses a disabled account, whatever its sign-in time', async () => {
    authMock.getUser.mockResolvedValue({ disabled: true, tokensValidAfterTime: new Date('2026-12-14T09:55:00.000Z').toUTCString() });
    await expect(handleRegisterSession(call(request(), 'u1'))).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(db.ids(SessionCollection)).toEqual([]);
  });

  it('accepts a token signed in after the revocation, and fails open when Auth is unavailable', async () => {
    authMock.getUser.mockResolvedValue({
      tokensValidAfterTime: new Date('2026-12-14T09:55:00.000Z').toUTCString(), metadata: { creationTime: 'Tue, 01 Dec 2026 00:00:00 GMT' },
    });
    await expect(handleRegisterSession(call(request(), 'u1'))).resolves.toMatchObject({ sessionKey: expect.any(String) });
    authMock.getUser.mockRejectedValue(Object.assign(new Error('down'), { code: 'auth/internal-error' }));
    await expect(handleRegisterSession(call(request(), 'u1'))).resolves.toMatchObject({ sessionKey: expect.any(String) });
    expect(db.ids(SessionCollection)).toHaveLength(2);
  });

  it('does not check revocation for an anonymous caller', async () => {
    await handleRegisterSession(call(request()));
    expect(authMock.getUser).not.toHaveBeenCalled();
  });

  it('refuses a tenant the signed-in user does not belong to', async () => {
    await expect(handleRegisterSession(call(request({ tenantId: 'kring' }), 'u1'))).rejects.toMatchObject({ code: 'permission-denied' });
    expect(db.ids(SessionCollection)).toEqual([]);
  });

  it('refuses an unknown tenant for an anonymous caller', async () => {
    await expect(handleRegisterSession(call(request({ tenantId: 'nope' })))).rejects.toMatchObject({ code: 'invalid-argument' });
  });
});

describe('handleRegisterSession: password reset and dormant account', () => {
  /** An old account, unused for long, whose password was reset at 09:55 after a request at 09:50; known on another network. */
  const seedTakeover = () => {
    authMock.getUser.mockResolvedValue({
      tokensValidAfterTime: 'Mon, 14 Dec 2026 09:55:00 GMT', metadata: { creationTime: 'Wed, 01 Jan 2025 00:00:00 GMT' },
    });
    db.seed(`${SecurityCountersCollection}/${counterId('resetRequested', 'account', 'u1', '2026121409')}`, { m: { '50': 1 } });
    db.seed(`${KnownNetworksCollection}/u1`, {
      asns: [{ asn: 3320, firstSeen: '2026-12-01T00:00:00.000Z', lastSeen: '2026-12-13T00:00:00.000Z' }], devices: [],
    });
  };

  it('a new session fires both rules, with a single Auth lookup', async () => {
    seedTakeover();
    await handleRegisterSession(call(request(), 'u1'));
    expect(events()).toEqual([expect.objectContaining({ type: 'unusualSession', rules: ['newNet', 'pwReset', 'dormant'], score: 85 })]);
    expect(authMock.getUser).toHaveBeenCalledTimes(1);
  });

  it('a claimed anonymous session fires both rules', async () => {
    const { sessionKey } = await handleRegisterSession(call(request()));
    seedTakeover();
    vi.setSystemTime(new Date('2026-12-14T10:16:00.000Z'));
    await handleRegisterSession(call(request({ phase: 'heartbeat', sessionKey }), 'u1'));
    expect(events().map((e) => e.rules)).toEqual([['newNet', 'pwReset', 'dormant']]);
  });

  it('a heartbeat from a changed network fires neither', async () => {
    seedTakeover();
    db.seed(`${SessionCollection}/own`, {
      userKey: 'u1', tenants: ['scs'], isActive: true, country: 'CH', asn: 99, startedAt: '20261214111000', lastSeenAt: '20261214111000',
    });
    await handleRegisterSession(call(request({ phase: 'heartbeat', sessionKey: 'own' }), 'u1'));
    expect(events().map((e) => e.rules)).toEqual([['newNet']]);
  });

  it('a failed Auth lookup is not repeated and fires neither', async () => {
    seedTakeover();
    authMock.getUser.mockRejectedValue(Object.assign(new Error('down'), { code: 'auth/internal-error' }));
    await handleRegisterSession(call(request(), 'u1'));
    expect(events().map((e) => e.rules)).toEqual([['newNet']]);
    expect(authMock.getUser).toHaveBeenCalledTimes(1);
  });
});

describe('zurichStoreDateTimeToIso', () => {
  it('reads a Zurich wall clock in winter and summer time', () => {
    expect(zurichStoreDateTimeToIso('20261214111500')).toBe('2026-12-14T10:15:00.000Z');
    expect(zurichStoreDateTimeToIso('20260701120000')).toBe('2026-07-01T10:00:00.000Z');
    expect(zurichStoreDateTimeToIso('2026')).toBe('');
  });
});
