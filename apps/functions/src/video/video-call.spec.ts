import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  process.env['JITSI_APP_SECRET'] = 'test-secret';
  process.env['MATRIX_ADMIN_TOKEN'] = 'test-token';
  return {
    db: undefined as unknown,
    /** localpart → membership ('join' | 'invite') */
    room: new Map<string, string>() as Map<string, string> | Error,
    rings: [] as { keys: string[]; callId: string }[],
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
  sendRingPush: async (keys: string[], _t: string, _n: string, callId: string) => { h.rings.push({ keys, callId }); },
  sendMissedPush: async (keys: string[]) => { if (keys.length) h.missed.push(keys); },
}));

import { fakeDb, type Store } from '../credit/testing/credit-fake-db';
import { answerVideoCall, startVideoCall } from './video-call';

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
  h.missed = [];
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
