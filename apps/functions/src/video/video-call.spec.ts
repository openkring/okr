import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  process.env['JITSI_APP_SECRET'] = 'test-secret';
  process.env['MATRIX_ADMIN_TOKEN'] = 'test-token';
  return {
    db: undefined as unknown,
    /** localpart → membership ('join' | 'invite') */
    room: new Map<string, string>() as Map<string, string> | Error,
    rings: [] as { keys: string[]; callId: string }[],
    ringTenants: [] as string[],
    missedTenants: [] as string[],
    missed: [] as string[][],
  };
});
vi.mock('firebase-admin/firestore', async (orig) => ({ ...(await orig<object>()), getFirestore: () => h.db }));
vi.mock('../matrix-simple/membership-sync', async (orig) => ({
  ...(await orig<object>()),
  readRoomMemberState: async (_roomId: string, _token: string, memberships: readonly string[] = ['join', 'invite']) => {
    if (h.room instanceof Error) throw h.room;
    return new Map([...h.room].filter(([, membership]) => memberships.includes(membership)));
  },
}));
vi.mock('./video-call.push', () => ({
  sendRingPush: async (keys: string[], tenantId: string, _n: string, callId: string) => { h.rings.push({ keys, callId }); h.ringTenants.push(tenantId); },
  sendMissedPush: async (keys: string[], tenantId: string) => { if (keys.length) { h.missed.push(keys); h.missedTenants.push(tenantId); } },
}));

import { fakeDb, type Store } from '../credit/testing/credit-fake-db';
import { answerVideoCall, inviteToVideoCall, rejoinVideoCall, startVideoCall } from './video-call';

type Result = Record<string, unknown>;
const call = (fn: unknown, uid: string, data: unknown) =>
  (fn as { run(r: unknown): Promise<Result> }).run({ app: {}, auth: { uid, token: {} }, data });

/** A person with a mixed-case key and a non-kiosk account in tenant scs. */
function member(store: Store, key: string, first: string): void {
  store[`persons/${key}`] = { firstName: first, lastName: 'Test', tenants: ['scs'] };
  store[`users/u-${key}`] = { personKey: key, tenants: ['scs'], roles: { registered: true } };
}

let store: Store;
beforeEach(() => {
  store = { 'app-config/scs': { enabledFeatures: ['video'] } };
  member(store, 'AnnaCaller', 'Anna');
  member(store, 'BeatXy', 'Beat');
  h.db = fakeDb(store);
  h.room = new Map();
  h.rings = [];
  h.ringTenants = [];
  h.missed = [];
  h.missedTenants = [];
});

const roomOf = (keys: string[], membership = 'join') => new Map(keys.map((k) => [k.toLowerCase(), membership] as [string, string]));

describe('startVideoCall', () => {
  it("refuses with 'not-enabled' when the tenant has no video block", async () => {
    store['app-config/scs'] = { enabledFeatures: ['chat'] };
    expect(await call(startVideoCall, 'u-AnnaCaller', { origin: 'person', inviteeKeys: ['BeatXy'] })).toEqual({ ok: false, reason: 'not-enabled' });
    store['app-config/scs'] = {}; // legacy config without the field: fail-closed
    expect(await call(startVideoCall, 'u-AnnaCaller', { origin: 'person', inviteeKeys: ['BeatXy'] })).toEqual({ ok: false, reason: 'not-enabled' });
    expect(h.rings).toEqual([]);
  });

  it('chat: rings the room members by their real, mixed-case personKeys, never the caller', async () => {
    h.room = roomOf(['AnnaCaller', 'BeatXy', 'okrbot']);
    const out = await call(startVideoCall, 'u-AnnaCaller', { origin: 'chat', matrixRoomId: '!room:kring.ch' });
    expect(out).toMatchObject({ ok: true, rungKeys: ['BeatXy'], ringLimitExceeded: false });
    const doc = store[`calls/${out['callId']}`];
    expect(doc['participantKeys']).toEqual(['AnnaCaller', 'BeatXy']);
    expect(Object.keys(doc['invitees'] as object)).toEqual(['AnnaCaller', 'BeatXy']);
    expect(h.rings).toEqual([{ keys: ['BeatXy'], callId: out['callId'] }]);
  });

  it('chat: more than 8 callable members ring nobody and enter participantKeys with their real keys', async () => {
    const others = Array.from({ length: 9 }, (_, i) => `Member${i}Key`);
    others.forEach((k) => member(store, k, k));
    h.room = roomOf(['AnnaCaller', ...others]);
    const out = await call(startVideoCall, 'u-AnnaCaller', { origin: 'chat', matrixRoomId: '!big:kring.ch' });
    expect(out).toMatchObject({ ok: true, rungKeys: [], ringLimitExceeded: true });
    const doc = store[`calls/${out['callId']}`];
    expect(doc['participantKeys']).toEqual(['AnnaCaller', ...others]);
    expect(doc['ringingKeys']).toEqual([]);
    expect(h.rings).toEqual([{ keys: [], callId: out['callId'] }]);
  });

  it('chat: a member without a callable account in the tenant is not rung', async () => {
    store['persons/NoAccount'] = { firstName: 'Nora', lastName: 'Test', tenants: ['scs'] };
    store['persons/KioskOnly'] = { firstName: 'Kiosk', lastName: 'Test', tenants: ['scs'] };
    store['users/u-kiosk'] = { personKey: 'KioskOnly', tenants: ['scs'], roles: { kiosk: true } };
    h.room = roomOf(['AnnaCaller', 'BeatXy', 'NoAccount', 'KioskOnly']);
    const out = await call(startVideoCall, 'u-AnnaCaller', { origin: 'chat', matrixRoomId: '!room:kring.ch' });
    expect(out).toMatchObject({ ok: true, rungKeys: ['BeatXy'] });
  });

  it('person: rings only invitees with a callable account in the tenant', async () => {
    store['users/u-kiosk'] = { personKey: 'KioskOnly', tenants: ['scs'], roles: { kiosk: true } };
    store['users/u-foreign'] = { personKey: 'Foreign', tenants: ['other'], roles: { registered: true } };
    const out = await call(startVideoCall, 'u-AnnaCaller', { origin: 'person', inviteeKeys: ['BeatXy', 'KioskOnly', 'Foreign'] });
    expect(out).toMatchObject({ ok: true, rungKeys: ['BeatXy'] });
    expect(await call(startVideoCall, 'u-AnnaCaller', { origin: 'person', inviteeKeys: ['KioskOnly'] })).toEqual({ ok: false, reason: 'no-account' });
  });

  it('chat: only joined members count — an invited member is not rung, an invited caller is not a member', async () => {
    h.room = new Map([...roomOf(['AnnaCaller']), ...roomOf(['BeatXy'], 'invite')]);
    expect(await call(startVideoCall, 'u-AnnaCaller', { origin: 'chat', matrixRoomId: '!room:kring.ch' })).toEqual({ ok: false, reason: 'no-account' });
    h.room = new Map([...roomOf(['AnnaCaller'], 'invite'), ...roomOf(['BeatXy'])]);
    expect(await call(startVideoCall, 'u-AnnaCaller', { origin: 'chat', matrixRoomId: '!room:kring.ch' })).toEqual({ ok: false, reason: 'not-participant' });
    expect(h.rings).toEqual([]);
  });

  it("chat: a caller who is not in the room is refused with 'not-participant'", async () => {
    h.room = roomOf(['BeatXy']);
    expect(await call(startVideoCall, 'u-AnnaCaller', { origin: 'chat', matrixRoomId: '!room:kring.ch' })).toEqual({ ok: false, reason: 'not-participant' });
  });

  it("chat: an unreadable room is refused with 'invalid', not an error", async () => {
    h.room = new Error('Failed to get room state: M_NOT_FOUND');
    expect(await call(startVideoCall, 'u-AnnaCaller', { origin: 'chat', matrixRoomId: '!gone:kring.ch' })).toEqual({ ok: false, reason: 'invalid' });
  });
});

describe('answerVideoCall', () => {
  it("maps a lone late answer to { ok: false, reason: 'ended' } and sends the missed push", async () => {
    const t = new Date(Date.now() - 60_000).toISOString();
    store['calls/c1'] = {
      tenants: ['scs'], callerKey: 'AnnaCaller', callerName: 'Anna Test', origin: 'person', matrixRoomId: '', state: 'ringing',
      invitees: {
        AnnaCaller: { state: 'accepted', name: 'Anna Test', invitedBy: 'AnnaCaller', invitedAt: t, answeredAt: t },
        BeatXy: { state: 'ringing', name: 'Beat Test', invitedBy: 'AnnaCaller', invitedAt: t },
      },
      ringingKeys: ['BeatXy'], participantKeys: ['AnnaCaller', 'BeatXy'], createdAt: t, endedAt: '', expireAt: null,
    };
    expect(await call(answerVideoCall, 'u-BeatXy', { callId: 'c1', accept: true })).toEqual({ ok: false, reason: 'ended' });
    expect(h.missed).toEqual([['BeatXy']]);
    expect((store['calls/c1']['invitees'] as Record<string, { state: string }>)['BeatXy'].state).toBe('missed');
  });
});

describe('UHU calls across clubs (spec 1.188 §8, O12)', () => {
  /** Rita (scs) asked Hans (p13) for help; neither club has the `video` add-on. */
  function uhuSeed(state = 'accepted'): void {
    store['app-config/scs'] = { enabledFeatures: ['chat'] };
    store['app-config/p13'] = { enabledFeatures: ['chat'] };
    store['persons/RitaReq'] = { firstName: 'Rita', lastName: 'Req' };
    store['persons/HansHelper'] = { firstName: 'Hans', lastName: 'Helper' };
    store['persons/CharlieThird'] = { firstName: 'Charlie', lastName: 'Third' };
    store['users/u-RitaReq'] = { personKey: 'RitaReq', tenants: ['scs'], roles: { registered: true } };
    store['users/u-HansHelper'] = { personKey: 'HansHelper', tenants: ['p13'], roles: { registered: true } };
    store['users/u-CharlieThird'] = { personKey: 'CharlieThird', tenants: ['scs'], roles: { registered: true } };
    store['uhu-requests/r1'] = {
      tenants: ['uhu'], level: '1ls', requesterPersonKey: 'RitaReq', helperPersonKey: 'HansHelper', requesterTenant: '', state,
    };
  }
  const startUhu = (uid: string, inviteeKeys: string[], key = 'r1') =>
    call(startVideoCall, uid, { origin: 'person', inviteeKeys, uhuRequestKey: key });

  it('lets the requester call the helper in another club, without video in either club, in room uhu-<key>', async () => {
    uhuSeed();
    const out = await startUhu('u-RitaReq', ['HansHelper']);
    expect(out).toMatchObject({ ok: true, roomName: 'uhu-r1', rungKeys: ['HansHelper'] });
    const doc = store[`calls/${out['callId']}`];
    expect(doc['tenants']).toEqual(['scs', 'p13']);
    expect(doc['uhuRequestKey']).toBe('r1');
    expect(h.ringTenants).toEqual(['p13']); // the callee is rung in their own club
  });

  it('lets the helper call the requester', async () => {
    uhuSeed();
    expect(await startUhu('u-HansHelper', ['RitaReq'])).toMatchObject({ ok: true, roomName: 'uhu-r1', rungKeys: ['RitaReq'] });
    expect(h.ringTenants).toEqual(['scs']);
  });

  it('refuses a request that is not accepted', async () => {
    for (const state of ['requested', 'done', 'declined', 'closed']) {
      uhuSeed(state);
      expect(await startUhu('u-RitaReq', ['HansHelper'])).toEqual({ ok: false, reason: 'ended' });
    }
    expect(h.rings).toEqual([]);
  });

  it('refuses a third person holding the key, and a party who names a third person', async () => {
    uhuSeed();
    expect(await startUhu('u-CharlieThird', ['HansHelper'])).toEqual({ ok: false, reason: 'not-participant' });
    expect(await startUhu('u-CharlieThird', ['RitaReq'])).toEqual({ ok: false, reason: 'not-participant' });
    expect(await startUhu('u-RitaReq', ['CharlieThird'])).toEqual({ ok: false, reason: 'not-participant' });
    expect(await startUhu('u-RitaReq', ['HansHelper', 'CharlieThird'])).toEqual({ ok: false, reason: 'not-participant' });
    expect(await startUhu('u-RitaReq', [])).toEqual({ ok: false, reason: 'invalid' });
    expect(await startUhu('u-RitaReq', ['HansHelper'], 'nope')).toEqual({ ok: false, reason: 'invalid' });
    expect(h.rings).toEqual([]);
  });

  it('refuses the key with any origin but person: it is no club-wide add-on bypass', async () => {
    uhuSeed();
    h.room = roomOf(['RitaReq', 'CharlieThird']);
    const chat = await call(startVideoCall, 'u-RitaReq', { origin: 'chat', matrixRoomId: '!room:kring.ch', uhuRequestKey: 'r1' });
    expect(chat).toEqual({ ok: false, reason: 'invalid' });
    expect(await call(startVideoCall, 'u-RitaReq', { uhuRequestKey: 'r1' })).toEqual({ ok: false, reason: 'invalid' });
    expect(h.rings).toEqual([]);
  });

  it('keeps refusing a cross-club call without the key: no add-on, and no callee in another club', async () => {
    uhuSeed();
    expect(await call(startVideoCall, 'u-RitaReq', { origin: 'person', inviteeKeys: ['HansHelper'] })).toEqual({ ok: false, reason: 'not-enabled' });
    store['app-config/scs'] = { enabledFeatures: ['video'] };
    expect(await call(startVideoCall, 'u-RitaReq', { origin: 'person', inviteeKeys: ['HansHelper'] })).toEqual({ ok: false, reason: 'no-account' });
  });

  it('lets the callee answer in a club without video; a third person and a finished request are refused', async () => {
    uhuSeed();
    const started = await startUhu('u-RitaReq', ['HansHelper']);
    const callId = started['callId'] as string;
    expect(await call(answerVideoCall, 'u-CharlieThird', { callId, accept: true })).toEqual({ ok: false, reason: 'not-participant' });
    store['uhu-requests/r1']['state'] = 'done';
    expect(await call(answerVideoCall, 'u-HansHelper', { callId, accept: true })).toEqual({ ok: false, reason: 'ended' });
    store['uhu-requests/r1']['state'] = 'accepted';
    expect(await call(answerVideoCall, 'u-HansHelper', { callId, accept: true })).toMatchObject({ ok: true, roomName: 'uhu-r1' });
  });

  it('lets a party rejoin while accepted, and never adds a third person to the call', async () => {
    uhuSeed();
    const started = await startUhu('u-RitaReq', ['HansHelper']);
    const callId = started['callId'] as string;
    expect(await call(rejoinVideoCall, 'u-RitaReq', { callId })).toMatchObject({ ok: true, roomName: 'uhu-r1' });
    expect(await call(rejoinVideoCall, 'u-CharlieThird', { callId })).toEqual({ ok: false, reason: 'not-participant' });
    expect(await call(inviteToVideoCall, 'u-RitaReq', { callId, inviteeKeys: ['CharlieThird'] })).toEqual({ ok: false, reason: 'not-participant' });
    store['uhu-requests/r1']['state'] = 'done';
    expect(await call(rejoinVideoCall, 'u-RitaReq', { callId })).toEqual({ ok: false, reason: 'ended' });
  });
});

describe('«Besetzt» (spec 1.187 §12 R13)', () => {
  /** Beat calls Carla and she answers: both are in a conversation. */
  async function beatTalksToCarla(): Promise<string> {
    member(store, 'CarlaZz', 'Carla');
    const started = await call(startVideoCall, 'u-BeatXy', { origin: 'person', inviteeKeys: ['CarlaZz'] });
    expect(await call(answerVideoCall, 'u-CarlaZz', { callId: started['callId'], accept: true })).toMatchObject({ ok: true });
    h.rings = [];
    return started['callId'] as string;
  }

  it('refuses a call to someone in a conversation with «busy» and rings nobody', async () => {
    await beatTalksToCarla();
    expect(await call(startVideoCall, 'u-AnnaCaller', { origin: 'person', inviteeKeys: ['BeatXy'] })).toEqual({ ok: false, reason: 'busy' });
    expect(h.rings).toEqual([]);
    expect(Object.keys(store).filter((k) => k.startsWith('calls/'))).toHaveLength(1);
  });

  it('rings the others and names the busy ones when only some are busy', async () => {
    await beatTalksToCarla();
    member(store, 'DoraQq', 'Dora');
    const out = await call(startVideoCall, 'u-AnnaCaller', { origin: 'person', inviteeKeys: ['BeatXy', 'DoraQq'] });
    expect(out).toMatchObject({ ok: true, rungKeys: ['DoraQq'], busyKeys: ['BeatXy'] });
    expect(store[`calls/${out['callId']}`]['participantKeys']).toEqual(['AnnaCaller', 'DoraQq']);
  });

  it('is not busy alone in a call, nor once the call ended', async () => {
    const callId = await beatTalksToCarla();
    const doc = store[`calls/${callId}`] as Record<string, unknown>;
    const invitees = doc['invitees'] as Record<string, Record<string, unknown>>;
    store[`calls/${callId}`] = { ...doc, invitees: { ...invitees, CarlaZz: { ...invitees['CarlaZz'], state: 'left' } } };
    expect(await call(startVideoCall, 'u-AnnaCaller', { origin: 'person', inviteeKeys: ['BeatXy'] })).toMatchObject({ ok: true, rungKeys: ['BeatXy'], busyKeys: [] });
  });

  it('adding a busy person to a running call is refused with «busy»', async () => {
    await beatTalksToCarla();
    member(store, 'DoraQq', 'Dora');
    const started = await call(startVideoCall, 'u-AnnaCaller', { origin: 'person', inviteeKeys: ['DoraQq'] });
    await call(answerVideoCall, 'u-DoraQq', { callId: started['callId'], accept: true });
    h.rings = [];
    expect(await call(inviteToVideoCall, 'u-AnnaCaller', { callId: started['callId'], inviteeKeys: ['BeatXy'] })).toEqual({ ok: false, reason: 'busy' });
    expect(h.rings).toEqual([]);
  });

  it('answers «busy» to nobody outside the call: a non-participant adding someone gets «not-participant»', async () => {
    const callId = await beatTalksToCarla();
    member(store, 'DoraQq', 'Dora');
    const started = await call(startVideoCall, 'u-AnnaCaller', { origin: 'person', inviteeKeys: ['DoraQq'] });
    h.rings = [];
    // Dora never answered, so she may not add anybody — not even to learn that Beat is busy
    expect(await call(inviteToVideoCall, 'u-DoraQq', { callId: started['callId'], inviteeKeys: ['BeatXy'] })).toEqual({ ok: false, reason: 'not-participant' });
    expect(await call(inviteToVideoCall, 'u-DoraQq', { callId: 'noSuchCall', inviteeKeys: ['BeatXy'] })).toEqual({ ok: false, reason: 'ended' });
    expect(callId).toBeTruthy();
  });

  it('a call in another club does not count: the person is rung as usual', async () => {
    const callId = await beatTalksToCarla();
    store[`calls/${callId}`] = { ...store[`calls/${callId}`], tenants: ['other'] };
    expect(await call(startVideoCall, 'u-AnnaCaller', { origin: 'person', inviteeKeys: ['BeatXy'] })).toMatchObject({ ok: true, rungKeys: ['BeatXy'], busyKeys: [] });
  });
});
