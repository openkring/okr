import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  KnownNetworksCollection, SecurityActivityCollection, SecurityEventCollection, SecurityEventHistoryCollection, SessionCollection, UserCollection,
} from '@okr/shared-models';
import type { SecurityEventHistoryEntry } from '@okr/shared-models';
import { FakeFirestore, FakeQuery } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => dbRef.current }));

const authMock = vi.hoisted(() => ({ revokeRefreshTokens: vi.fn(), updateUser: vi.fn() }));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => authMock }));

import { resetStepUpCache } from '../_shared/step-up';
import { appendHistory } from './history';
import { handleSecurityEvent, processSecurityEvent, setLegalHolds } from './handle-event';
import type { HandleSecurityEventAction, HandleSecurityEventCall } from './handle-event';
import { HOLD_LOOKBACK_MS } from './hold-activities';

const OPERATOR = 'op1';
const EVENT = 'ev1';
const eventPath = `${SecurityEventCollection}/${EVENT}`;

let db: FakeFirestore;
beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  resetStepUpCache();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T10:15:00.000Z'));
  authMock.revokeRefreshTokens.mockReset().mockResolvedValue(undefined);
  authMock.updateUser.mockReset().mockResolvedValue({});
  db.seed(`${UserCollection}/${OPERATOR}`, { tenants: ['bka'], roles: { registered: true, admin: true } });
  db.seed(`${UserCollection}/u1`, { tenants: ['scs'], roles: { registered: true, admin: true } });
  db.seed(eventPath, {
    tenants: ['scs'], createdAt: '20261214111000', type: 'signInForeign', status: 'open', uid: 'u1', ip: '203.0.113.5',
    country: 'US', asn: 7922, details: { device: 'chrome|macos|web' }, activityKeys: ['a1'], legalHold: false,
    handledBy: '', handledAt: '', note: '', historyCount: 0, historyHash: '',
  });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const call = (action: HandleSecurityEventAction | string, extra: Record<string, unknown> = {}, uid: string | null = OPERATOR): HandleSecurityEventCall => ({
  data: { eventKey: EVENT, action, ...extra },
  auth: uid ? { uid } : undefined,
});
const history = (): SecurityEventHistoryEntry[] =>
  db.ids(`${eventPath}/${SecurityEventHistoryCollection}`).map((id) => db.dump(`${eventPath}/${SecurityEventHistoryCollection}/${id}`) as unknown as SecurityEventHistoryEntry);
const event = (): Record<string, unknown> => db.dump(eventPath) as Record<string, unknown>;
const activity = (id: string, at: string, uid: string, ip: string): void =>
  db.seed(`${SecurityActivityCollection}/${id}`, { at, uid, ip, type: 'sessionStart', hold: false });
const held = (): string[] =>
  db.ids(SecurityActivityCollection).filter((id) => db.dump(`${SecurityActivityCollection}/${id}`)?.['hold'] === true);

describe('step-up (Plan F)', () => {
  const signedIn = (action: string, ageSeconds: number): HandleSecurityEventCall => ({
    ...call(action), auth: { uid: OPERATOR, token: { auth_time: Date.now() / 1000 - ageSeconds, firebase: { sign_in_provider: 'password' } } },
  });
  const run = (c: HandleSecurityEventCall): Promise<unknown> =>
    (handleSecurityEvent as unknown as { run: (r: unknown) => Promise<unknown> }).run({ ...c, app: { appId: 'a' }, rawRequest: { headers: {} } });
  const reauth = { code: 'failed-precondition', message: 'reauth-required' };
  beforeEach(() => { db.seed('security-counters/stepUp', { enforce: true }); });

  it('disableAccount with a stale sign-in changes nothing and writes no history entry', async () => {
    const before = event();
    await expect(run(signedIn('disableAccount', 3600))).rejects.toMatchObject(reauth);
    expect(authMock.updateUser).not.toHaveBeenCalled();
    expect(authMock.revokeRefreshTokens).not.toHaveBeenCalled();
    expect(history()).toEqual([]);
    expect(event()).toEqual(before);
  });

  it('the callable passes the token on: a fresh sign-in disables the account', async () => {
    expect(await run(signedIn('disableAccount', 10))).toEqual({ ok: true });
    expect(authMock.updateUser).toHaveBeenCalledWith('u1', { disabled: true });
  });

  it('a call without a token is refused', async () => {
    await expect(processSecurityEvent(call('disableAccount'))).rejects.toMatchObject(reauth);
  });

  it.each(['acknowledge', 'falsePositive', 'forceLogout', 'legalHold', 'releaseHold', 'allowOnce'])('%s asks nothing', async (action) => {
    if (action === 'allowOnce') db.tamper(eventPath, { type: 'blockedSignIn' });
    expect(await run(signedIn(action, 3600))).toEqual({ ok: true });
  });

  it('the own account and an event without a user are refused before the question', async () => {
    db.tamper(eventPath, { uid: OPERATOR });
    await expect(run(signedIn('disableAccount', 3600))).rejects.toMatchObject({ message: 'you cannot lock yourself out' });
    db.tamper(eventPath, { uid: '' });
    await expect(run(signedIn('disableAccount', 3600))).rejects.toMatchObject({ message: 'the event names no user' });
  });

  it('a half-done disableAccount can be finished after the confirmation', async () => {
    authMock.revokeRefreshTokens.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'auth/internal-error' }));
    await expect(run(signedIn('disableAccount', 10))).rejects.toMatchObject({ code: 'internal' });
    expect(event()['status']).toBe('actioned');
    await expect(run(signedIn('disableAccount', 3600))).rejects.toMatchObject(reauth);
    expect(await run(signedIn('disableAccount', 10))).toEqual({ ok: true });
    expect(history().map((h) => h.details['outcome']).sort()).toEqual(['ok', 'partial']);
  });
});

describe('handleSecurityEvent', () => {
  it('a non-operator is refused', async () => {
    await expect(processSecurityEvent(call('acknowledge', {}, 'u1'))).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(processSecurityEvent(call('acknowledge', {}, null))).rejects.toMatchObject({ code: 'unauthenticated' });
    // a tenant admin of bka who also belongs to another tenant is not the operator either
    db.seed(`${UserCollection}/mixed`, { tenants: ['bka', 'scs'], roles: { admin: true } });
    await expect(processSecurityEvent(call('acknowledge', {}, 'mixed'))).rejects.toMatchObject({ code: 'permission-denied' });
    expect(event()['status']).toBe('open');
    expect(history()).toEqual([]);
  });

  it('rejects invalid input', async () => {
    await expect(processSecurityEvent(call('explode'))).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(processSecurityEvent({ data: { eventKey: '../x', action: 'acknowledge' }, auth: { uid: OPERATOR } })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(processSecurityEvent(call('note', { note: '   ' }))).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(processSecurityEvent(call('note', { note: 'x'.repeat(2001) }))).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(processSecurityEvent({ data: { eventKey: 'nope', action: 'acknowledge' }, auth: { uid: OPERATOR } })).rejects.toMatchObject({ code: 'not-found' });
  });

  it('verify reports a broken chain', async () => {
    await appendHistory(EVENT, { by: 'system:test', kind: 'created', text: 'erstellt', details: {} });
    await appendHistory(EVENT, { by: 'system:test', kind: 'pushSent', text: 'push', details: {} });
    expect(await processSecurityEvent(call('verify'))).toEqual({ ok: true });
    db.tamper(`${eventPath}/${SecurityEventHistoryCollection}/000001`, { text: 'geändert' });
    expect(await processSecurityEvent(call('verify'))).toEqual({ ok: false, brokenAt: 1 }); // 1-based: the first entry
    expect(history()).toHaveLength(2); // verify only reads
  });

  it('forceLogout revokes tokens and ends sessions', async () => {
    db.seed(`${SessionCollection}/s1`, { userKey: 'u1', isActive: true, startedAt: '20261214110000', endedAt: '', durationSeconds: 0 });
    db.seed(`${SessionCollection}/s2`, { userKey: 'u1', isActive: false, startedAt: '20261213110000', endedAt: '20261213120000', durationSeconds: 3600 });
    db.seed(`${SessionCollection}/s3`, { userKey: 'u2', isActive: true, startedAt: '20261214110000', endedAt: '', durationSeconds: 0 });
    expect(await processSecurityEvent(call('forceLogout'))).toEqual({ ok: true });
    expect(authMock.revokeRefreshTokens).toHaveBeenCalledWith('u1');
    expect(db.dump(`${SessionCollection}/s1`)).toMatchObject({ isActive: false, endedAt: '20261214111500', endedBy: 'forceLogout', durationSeconds: 900 });
    expect(db.dump(`${SessionCollection}/s2`)).toMatchObject({ endedAt: '20261213120000', durationSeconds: 3600 });
    expect(db.dump(`${SessionCollection}/s3`)).toMatchObject({ isActive: true });
    expect(event()).toMatchObject({ status: 'actioned', handledBy: OPERATOR, handledAt: '2026-12-14T10:15:00.000Z' });
    expect(history()).toEqual([expect.objectContaining({ by: OPERATOR, kind: 'action', details: expect.objectContaining({ action: 'forceLogout', outcome: 'ok', from: 'open', to: 'actioned', tokensRevoked: 'true', sessionsEnded: '1', batchesCommitted: '1/1' }) })]);
  });

  it('refuses forceLogout on an event without uid', async () => {
    db.tamper(eventPath, { uid: '' });
    await expect(processSecurityEvent(call('forceLogout'))).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(authMock.revokeRefreshTokens).not.toHaveBeenCalled();
    expect(history()).toEqual([]);
  });

  it('refuses forceLogout on own account', async () => {
    db.tamper(eventPath, { uid: OPERATOR });
    await expect(processSecurityEvent(call('forceLogout'))).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(authMock.revokeRefreshTokens).not.toHaveBeenCalled();
    expect(event()['status']).toBe('open');
    expect(history()).toEqual([]);
  });

  it('records a partly applied forceLogout in one entry and fails with internal', async () => {
    db.seed(`${SessionCollection}/s1`, { userKey: 'u1', isActive: true, startedAt: '20261214110000', endedAt: '', durationSeconds: 0 });
    const batch = db.batch();
    vi.spyOn(batch, 'commit').mockRejectedValue(Object.assign(new Error('secret detail'), { code: 'unavailable' }));
    vi.spyOn(db, 'batch').mockReturnValue(batch);
    await expect(processSecurityEvent(call('forceLogout'))).rejects.toMatchObject({ code: 'internal' });
    expect(authMock.revokeRefreshTokens).toHaveBeenCalledWith('u1');
    const h = history();
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ by: OPERATOR, kind: 'action', details: expect.objectContaining({ outcome: 'partial', tokensRevoked: 'true', batchesCommitted: '0/1', errorCode: 'unavailable' }) });
    expect(JSON.stringify(h[0])).not.toContain('secret detail');
    expect(event()).toMatchObject({ status: 'actioned', historyCount: 1 }); // the tokens are revoked: the account was acted on
  });

  it('records a failed disableAccount and leaves the status', async () => {
    authMock.updateUser.mockRejectedValue(Object.assign(new Error('nope'), { code: 'auth/user-not-found' }));
    await expect(processSecurityEvent(call('disableAccount'))).rejects.toMatchObject({ code: 'internal' });
    expect(history()).toEqual([expect.objectContaining({ details: expect.objectContaining({ outcome: 'failed', accountDisabled: 'false', errorCode: 'auth/user-not-found' }) })]);
    expect(event()['status']).toBe('open');
  });

  it('a failed releaseHold keeps the event held', async () => {
    activity('a1', '2026-12-14T10:10:00.000Z', 'u1', '203.0.113.5');
    await processSecurityEvent(call('legalHold'));
    const batch = db.batch();
    vi.spyOn(batch, 'commit').mockRejectedValue(Object.assign(new Error('x'), { code: 'aborted' }));
    vi.spyOn(db, 'batch').mockReturnValue(batch);
    await expect(processSecurityEvent(call('releaseHold'))).rejects.toMatchObject({ code: 'internal' });
    expect(event()['legalHold']).toBe(true);
    expect(history().map((e) => e.details['outcome'])).toEqual(['ok', 'failed']);
  });

  it('refuses disableAccount on own account', async () => {
    db.tamper(eventPath, { uid: OPERATOR });
    await expect(processSecurityEvent(call('disableAccount'))).rejects.toMatchObject({ code: 'failed-precondition' });
    await expect(processSecurityEvent(call('forceLogout'))).rejects.toMatchObject({ code: 'failed-precondition' });
    db.tamper(eventPath, { uid: '' });
    await expect(processSecurityEvent(call('disableAccount'))).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(authMock.updateUser).not.toHaveBeenCalled();
    expect(authMock.revokeRefreshTokens).not.toHaveBeenCalled();
    expect(history()).toEqual([]);
  });

  it('disableAccount disables the Auth user', async () => {
    expect(await processSecurityEvent(call('disableAccount'))).toEqual({ ok: true });
    expect(authMock.updateUser).toHaveBeenCalledWith('u1', { disabled: true });
    expect(event()['status']).toBe('actioned');
  });

  it('disableAccount also revokes the tokens and ends the active sessions', async () => {
    db.seed(`${SessionCollection}/s1`, { userKey: 'u1', isActive: true, startedAt: '20261214110000', endedAt: '', durationSeconds: 0 });
    await processSecurityEvent(call('disableAccount'));
    expect(authMock.revokeRefreshTokens).toHaveBeenCalledWith('u1');
    expect(db.dump(`${SessionCollection}/s1`)).toMatchObject({ isActive: false, endedBy: 'forceLogout' });
    expect(history()[0].details).toMatchObject({ outcome: 'ok', accountDisabled: 'true', tokensRevoked: 'true', sessionsEnded: '1' });
  });

  it('records a disabled account whose revocation failed as partial', async () => {
    authMock.revokeRefreshTokens.mockRejectedValue(Object.assign(new Error('x'), { code: 'auth/internal-error' }));
    await expect(processSecurityEvent(call('disableAccount'))).rejects.toMatchObject({ code: 'internal' });
    expect(history()[0].details).toMatchObject({ outcome: 'partial', accountDisabled: 'true', tokensRevoked: 'false' });
    expect(event()['status']).toBe('actioned');
  });

  it('falsePositive remembers the network and device', async () => {
    await processSecurityEvent(call('falsePositive'));
    expect(event()).toMatchObject({ status: 'falsePositive', handledBy: OPERATOR });
    expect(db.dump(`${KnownNetworksCollection}/u1`)).toMatchObject({
      asns: [expect.objectContaining({ asn: 7922 })], devices: [expect.objectContaining({ device: 'chrome|macos|web' })],
      countries: [expect.objectContaining({ country: 'US' })],
    });
  });

  it('legalHold marks the activities in the window', async () => {
    activity('a1', '2026-12-14T10:10:00.000Z', 'u1', '203.0.113.5'); // the event's own (earliest) activity
    activity('a2', '2026-12-08T10:10:00.000Z', 'u1', '198.51.100.1'); // 6 days before: inside by uid
    activity('a3', '2026-12-07T10:09:59.000Z', 'u1', '198.51.100.1'); // just over 7 days before: outside
    activity('a4', '2026-12-10T00:00:00.000Z', 'u9', '203.0.113.5'); // other user, same ip: inside by ip
    activity('a5', '2026-12-10T00:00:00.000Z', 'u9', '192.0.2.1'); // unrelated
    expect(HOLD_LOOKBACK_MS).toBe(7 * 24 * 60 * 60 * 1000);
    expect(await processSecurityEvent(call('legalHold'))).toEqual({ ok: true });
    expect(held()).toEqual(['a1', 'a2', 'a4']);
    expect(event()['legalHold']).toBe(true);
    expect(event()['status']).toBe('open');
    expect(history()).toEqual([expect.objectContaining({ by: OPERATOR, kind: 'legalHold', details: expect.objectContaining({ hold: 'set', activities: '3' }) })]);
  });

  it('legalHold writes in batches of at most 400', async () => {
    for (let i = 0; i < 450; i++) activity(`b${String(i).padStart(3, '0')}`, '2026-12-13T10:00:00.000Z', 'u1', '');
    await processSecurityEvent(call('legalHold'));
    expect(held()).toHaveLength(450);
    expect(Math.max(...db.batchSizes)).toBeLessThanOrEqual(400);
  });

  it('releaseHold clears hold', async () => {
    activity('a1', '2026-12-14T10:10:00.000Z', 'u1', '203.0.113.5');
    activity('a2', '2026-12-08T10:10:00.000Z', 'u1', '198.51.100.1');
    await processSecurityEvent(call('legalHold'));
    expect(await processSecurityEvent(call('releaseHold'))).toEqual({ ok: true });
    expect(held()).toEqual([]);
    expect(event()['legalHold']).toBe(false);
    expect(history().map((h) => [h.kind, h.details['hold']])).toEqual([['legalHold', 'set'], ['legalHold', 'released']]);
  });

  it('releaseHold of an event older than 90 days blanks ip/userAgent of it and its old activities', async () => {
    db.tamper(eventPath, { createdAt: '20260801120000', userAgent: 'UA' });
    db.seed(`${SecurityActivityCollection}/a1`, { at: '2026-08-01T10:00:00.000Z', uid: 'u1', ip: '203.0.113.5', userAgent: 'UA', type: 'sessionStart', hold: false });
    db.seed(`${SecurityActivityCollection}/a3`, { at: '2026-12-10T10:00:00.000Z', uid: 'u1', ip: '203.0.113.5', userAgent: 'UA', type: 'sessionStart', hold: false });
    await processSecurityEvent(call('legalHold'));
    expect(held()).toEqual(['a1', 'a3']);
    await processSecurityEvent(call('releaseHold'));
    expect(held()).toEqual([]);
    expect(db.dump(`${SecurityActivityCollection}/a1`)).toMatchObject({ ip: '', userAgent: '', hold: false });
    expect(db.dump(`${SecurityActivityCollection}/a3`)).toMatchObject({ ip: '203.0.113.5', userAgent: 'UA' });
    expect(event()).toMatchObject({ legalHold: false, ip: '', userAgent: '' });
  });

  it('releaseHold of a recent event keeps its ip', async () => {
    await processSecurityEvent(call('legalHold'));
    await processSecurityEvent(call('releaseHold'));
    expect(event()['ip']).toBe('203.0.113.5');
  });

  it('releaseHold keeps activities another held event still covers', async () => {
    activity('a1', '2026-12-14T10:10:00.000Z', 'u1', '203.0.113.5');
    activity('a2', '2026-12-08T10:10:00.000Z', 'u1', '198.51.100.1');
    db.seed(`${SecurityEventCollection}/ev2`, {
      tenants: ['scs'], createdAt: '20261213110000', status: 'open', uid: 'u9', ip: '198.51.100.1', activityKeys: [], legalHold: true,
    });
    await processSecurityEvent(call('legalHold'));
    await processSecurityEvent(call('releaseHold'));
    expect(held()).toEqual(['a2']); // ev2 holds ip 198.51.100.1 from 2026-12-06
  });

  it('every action appends one history entry', async () => {
    const actions: [HandleSecurityEventAction, Record<string, unknown>][] = [
      ['acknowledge', {}], ['note', { note: '  Rückfrage beim Mitglied  ' }], ['falsePositive', { note: 'Ferien' }],
      ['forceLogout', {}], ['disableAccount', {}], ['legalHold', {}], ['releaseHold', {}],
    ];
    for (const [action, extra] of actions) await processSecurityEvent(call(action, extra));
    await processSecurityEvent(call('verify'));
    const h = history();
    expect(h.map((e) => e.kind)).toEqual(['statusChanged', 'note', 'statusChanged', 'action', 'action', 'legalHold', 'legalHold']);
    expect(h.every((e) => e.by === OPERATOR)).toBe(true);
    expect(h[0].details).toMatchObject({ from: 'open', to: 'acknowledged' });
    expect(h[1].text).toBe('Rückfrage beim Mitglied');
    expect(h[2].text).toBe('Ferien');
    expect(event()['historyCount']).toBe(7);
    expect(await processSecurityEvent(call('verify'))).toEqual({ ok: true });
  });
});

describe('allowOnce', () => {
  const blocked = (over: Record<string, unknown> = {}): void => db.tamper(eventPath, { type: 'blockedSignIn', country: 'BR', ...over });
  const permits = () => db.dump(`${KnownNetworksCollection}/u1`)?.['permits'];

  it('allows the country for 24 hours and writes one history entry', async () => {
    blocked();
    expect(await processSecurityEvent(call('allowOnce'))).toEqual({ ok: true });
    expect(permits()).toEqual([{ country: 'BR', until: '2026-12-15T10:15:00.000Z' }]);
    expect(event()).toMatchObject({ status: 'actioned', handledBy: OPERATOR });
    expect(history()).toHaveLength(1);
    expect(history()[0]).toMatchObject({ by: OPERATOR, kind: 'action', details: { action: 'allowOnce', outcome: 'ok', country: 'BR', from: 'open', to: 'actioned' } });
    expect(history()[0].text).toContain('Anmeldung aus diesem Land für 24 Stunden erlaubt');
  });

  it('clears the lock of the Benutzername, so that the person need not wait', async () => {
    blocked();
    db.tamper(`${UserCollection}/u1`, { loginId: 'anna' });
    const lock = `login-throttle/${createHash('sha256').update('scs:anna').digest('hex')}`;
    db.seed(lock, { failures: 0, lockedUntil: Date.now() + 60_000 });
    db.seed('login-throttle/other', { failures: 1, lockedUntil: 0 });
    await processSecurityEvent(call('allowOnce'));
    expect(db.ids('login-throttle')).toEqual(['other']);
    expect(history()[0].details).toMatchObject({ outcome: 'ok', loginLockCleared: 'true' });
  });

  it('a lock that cannot be cleared does not fail the action', async () => {
    blocked();
    db.tamper(`${UserCollection}/u1`, { loginId: 'anna' });
    const collection = db.collection.bind(db);
    vi.spyOn(db, 'collection').mockImplementation((name) => {
      if (name === 'login-throttle') throw Object.assign(new Error('x'), { code: 14 });
      return collection(name);
    });
    expect(await processSecurityEvent(call('allowOnce'))).toEqual({ ok: true });
    expect(permits()).toHaveLength(1);
    expect(event()['status']).toBe('actioned');
    expect(history()[0].details).toMatchObject({ outcome: 'ok', loginLockCleared: 'false' });
  });

  it.each([['another type', { type: 'signInForeign' }], ['no user', { uid: '' }], ['no country', { country: '' }]])('%s is refused and changes nothing', async (_name, over) => {
    blocked(over);
    await expect(processSecurityEvent(call('allowOnce'))).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(db.ids(KnownNetworksCollection)).toEqual([]);
    expect(history()).toEqual([]);
    expect(event()['status']).toBe('open');
  });

  it('the operator may allow the own account, a tenant admin nobody', async () => {
    blocked();
    await expect(processSecurityEvent(call('allowOnce', {}, 'u1'))).rejects.toMatchObject({ code: 'permission-denied' });
    blocked({ uid: OPERATOR });
    expect(await processSecurityEvent(call('allowOnce'))).toEqual({ ok: true });
    expect(db.ids(KnownNetworksCollection)).toEqual([OPERATOR]);
  });

  it('a permit that cannot be stored leaves the event open, with an entry that says so', async () => {
    blocked();
    const collection = db.collection.bind(db);
    vi.spyOn(db, 'collection').mockImplementation((name) => {
      if (name === KnownNetworksCollection) throw Object.assign(new Error('x'), { code: 14 });
      return collection(name);
    });
    await expect(processSecurityEvent(call('allowOnce'))).rejects.toMatchObject({ code: 'internal' });
    expect(event()['status']).toBe('open');
    expect(history().map((h) => h.details['outcome'])).toEqual(['failed']);
  });
});

describe('setLegalHolds (for the forensic report)', () => {
  it('holds the event and its activities like the action, with one history entry', async () => {
    activity('a1', '2026-12-14T10:10:00.000Z', 'u1', '203.0.113.5');
    await setLegalHolds([EVENT], OPERATOR, Infinity);
    expect(held()).toEqual(['a1']);
    expect(event()['legalHold']).toBe(true);
    expect(history()).toEqual([expect.objectContaining({ by: OPERATOR, kind: 'legalHold', text: 'Beweise gesichert', details: expect.objectContaining({ hold: 'set' }) })]);
  });

  it('holds more activities than one page of the query', async () => {
    for (let i = 0; i < 1200; i++) activity(`m${i}`, '2026-12-14T10:10:00.000Z', 'u1', '203.0.113.5');
    await setLegalHolds([EVENT], OPERATOR, Infinity);
    expect(held()).toHaveLength(1200);
  });

  it('fails for an unknown event', async () => {
    await expect(setLegalHolds(['nope'], OPERATOR, Infinity)).rejects.toMatchObject({ code: 'not-found' });
  });

  it('reads a user and a network that two events share once, over the widest window', async () => {
    db.seed(`${SecurityEventCollection}/ev2`, {
      tenants: ['scs'], createdAt: '20261210110000', status: 'open', uid: 'u1', ip: '203.0.113.5', activityKeys: [], legalHold: false, historyCount: 0, historyHash: '',
    });
    activity('a1', '2026-12-14T10:10:00.000Z', 'u1', '203.0.113.5');
    activity('a2', '2026-12-04T10:10:00.000Z', 'u1', '203.0.113.5'); // only in the window of ev2
    const get = vi.spyOn(FakeQuery.prototype, 'get');
    const res = await setLegalHolds([EVENT, 'ev2'], OPERATOR, Infinity);
    expect(get.mock.contexts.filter((q) => (q as FakeQuery).path === SecurityActivityCollection)).toHaveLength(2); // one per user, one per network
    expect(held()).toEqual(['a1', 'a2']);
    expect(res).toEqual({ starts: ['2026-12-07T10:10:00.000Z', '2026-12-03T10:00:00.000Z'], to: '2026-12-14T10:15:00.000Z' });
    expect(history()[0].details).toMatchObject({ activities: '1' });
    expect(db.dump(`${SecurityEventCollection}/ev2`)).toMatchObject({ legalHold: true, historyCount: 1 });
  });

  it('gives up with its own code when the time is over, and says so in the history', async () => {
    for (let i = 0; i < 900; i++) activity(`m${i}`, '2026-12-14T10:10:00.000Z', 'u1', '203.0.113.5');
    const until = Date.now() + 60_000;
    const batch = db.batch.bind(db);
    vi.spyOn(db, 'batch').mockImplementation(() => { vi.setSystemTime(until); return batch(); }); // the first batch takes all the time
    await expect(setLegalHolds([EVENT], OPERATOR, until)).rejects.toMatchObject({ code: 'deadline-exceeded' });
    expect(held()).toHaveLength(400);
    expect(history()).toEqual([expect.objectContaining({ details: expect.objectContaining({ outcome: 'partial', errorCode: 'deadline-exceeded' }) })]);
  });
});

describe('what a legal hold covers', () => {
  const other = (over: Record<string, unknown> = {}): void => db.seed(`${SecurityEventCollection}/ev2`, {
    tenants: ['scs'], createdAt: '20261214110000', status: 'open', uid: '', ip: '', activityKeys: ['x1'], legalHold: true, ...over,
  });

  it('holds the linked activities of other users and networks, and releases them', async () => {
    db.tamper(eventPath, { activityKeys: ['a1', 'x1', 'gone'] });
    activity('a1', '2026-12-14T10:10:00.000Z', 'u1', '203.0.113.5');
    activity('x1', '2026-12-14T10:11:00.000Z', 'u7', '192.0.2.9');
    await processSecurityEvent(call('legalHold'));
    expect(held()).toEqual(['a1', 'x1']);
    await processSecurityEvent(call('releaseHold'));
    expect(held()).toEqual([]);
  });

  it('keeps a linked activity that another held event links too', async () => {
    db.tamper(eventPath, { activityKeys: ['x1'] });
    activity('x1', '2026-12-14T10:11:00.000Z', 'u7', '192.0.2.9');
    other();
    await processSecurityEvent(call('legalHold'));
    await processSecurityEvent(call('releaseHold'));
    expect(held()).toEqual(['x1']);
  });

  it.each(['unknown', ''])('the network "%s" selects no activity', async (ip) => {
    db.tamper(eventPath, { uid: '', ip, activityKeys: [] });
    activity('s1', '2026-12-14T10:00:00.000Z', 'u8', ip);
    await processSecurityEvent(call('legalHold'));
    expect(held()).toEqual([]);
  });

  it('a release frees what an earlier version held for the network "unknown", and another such event does not stop it', async () => {
    db.tamper(eventPath, { uid: '', ip: 'unknown', activityKeys: [], legalHold: true });
    other({ ip: 'unknown', activityKeys: [] });
    activity('s1', '2026-12-14T10:00:00.000Z', 'u8', 'unknown');
    db.tamper(`${SecurityActivityCollection}/s1`, { hold: true });
    await processSecurityEvent(call('releaseHold'));
    expect(held()).toEqual([]);
  });
});
