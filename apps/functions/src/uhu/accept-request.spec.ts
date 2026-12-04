import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-admin/firestore', () => ({
  getFirestore: vi.fn(),
  FieldValue: { increment: (operand: number) => ({ methodName: 'FieldValue.increment', operand }) },
}));
vi.mock('firebase-admin/auth', () => ({ getAuth: vi.fn() }));
vi.mock('firebase-functions/params', () => ({ defineSecret: (name: string) => ({ name, value: () => 'tok' }) }));
vi.mock('../srv/push', () => ({ pushToPersons: vi.fn(async () => ({ recipients: 1, sent: 1, failed: 0 })) }));

import { getFirestore } from 'firebase-admin/firestore';
import { pushToPersons } from '../srv/push';
import { fakeDb, type Store } from '../credit/testing/credit-fake-db';
import { handleAcceptUhuRequest } from './accept-request';

const HOST = 'bkchat.etke.host';
const json = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 400, json: async () => body, text: async () => JSON.stringify(body) });

const seed = (): Store => ({
  'users/req': { tenants: ['scs'], personKey: 'reqP' },
  'users/helperU': { tenants: ['p13'], personKey: 'HelperP' },
  'app-config/scs': {},
  'app-config/p13': {},
  'uhu-requests/r1': {
    tenants: ['uhu'], level: '1ls', helperKey: 'HelperP', helperPersonKey: 'HelperP', requesterPersonKey: 'reqP',
    requesterTenant: '', title: 'Chat einrichten', state: 'requested', matrixRoomId: '',
  },
});
const call = (uid: string, key = 'r1') => handleAcceptUhuRequest({ auth: { uid }, data: { key } } as never);

async function refusal(p: Promise<unknown>): Promise<{ code: string }> {
  try { await p; } catch (e) { return { code: (e as { code: string }).code }; }
  throw new Error('expected a refusal');
}

describe('acceptUhuRequest', () => {
  const fetchMock = vi.fn();
  let store: Store;
  beforeEach(() => {
    store = seed();
    vi.mocked(getFirestore).mockReturnValue(fakeDb(store));
    vi.mocked(pushToPersons).mockClear();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/createRoom')) return json({ room_id: '!uhu:hs' });
      return json({ user_id: '@bk2-bot:hs', event_id: '$e' }); // user exists, whoami, invite, join, send
    });
  });
  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
  });
  const calls = () => fetchMock.mock.calls.map(([url, init]) => ({ url: String(url), init: init as RequestInit | undefined }));

  it('creates a bot room with the neutral uhu marker, joins both persons and accepts the request', async () => {
    expect(await call('helperU')).toEqual({ matrixRoomId: '!uhu:hs' });
    const create = calls().find((c) => c.url.endsWith('/createRoom'))!;
    const body = JSON.parse(create.init!.body as string);
    expect(body.initial_state).toContainEqual({ type: 'org.okr.tenant', state_key: '', content: { tenants: ['uhu'] } });
    expect(body.is_direct).toBe(true);
    expect(body.name).toBe('UHU: Chat einrichten');
    const joined = calls().filter((c) => c.url.includes('/admin/v1/join/')).map((c) => JSON.parse(c.init!.body as string).user_id);
    expect(joined).toEqual(expect.arrayContaining([`@reqp:${HOST}`, `@helperp:${HOST}`]));
    expect(store['uhu-requests/r1']).toMatchObject({ state: 'accepted', matrixRoomId: '!uhu:hs' });
    expect(store['uhu-requests/r1']['answeredAt']).toMatch(/^\d{14}$/);
    const firstMessage = calls().find((c) => c.url.includes('/send/m.room.message/'))!;
    expect(JSON.parse(firstMessage.init!.body as string).body).toContain('UHU-Anfrage: Chat einrichten');
    expect(vi.mocked(pushToPersons).mock.calls[0][0]).toEqual(['reqP']);
  });

  it('never writes a club id into the room state, whatever the clubs (ruling R12)', async () => {
    store['users/helperU'] = { tenants: ['scs'], personKey: 'HelperP' };
    await call('helperU');
    const body = JSON.parse(calls().find((c) => c.url.endsWith('/createRoom'))!.init!.body as string);
    expect(body.initial_state).toContainEqual({ type: 'org.okr.tenant', state_key: '', content: { tenants: ['uhu'] } });
    expect(JSON.stringify(body.initial_state)).not.toMatch(/scs|p13/);
  });

  it('is idempotent: with matrixRoomId set it creates no room and returns the same id', async () => {
    store['uhu-requests/r1'] = { ...store['uhu-requests/r1'], state: 'accepted', matrixRoomId: '!old:hs' };
    expect(await call('helperU')).toEqual({ matrixRoomId: '!old:hs' });
    expect(calls().some((c) => c.url.endsWith('/createRoom'))).toBe(false);
  });

  it('refuses the requester', async () => {
    expect(await refusal(call('req'))).toMatchObject({ code: 'permission-denied' });
    expect(calls().some((c) => c.url.endsWith('/createRoom'))).toBe(false);
  });

  it('refuses a request that is no longer requested', async () => {
    store['uhu-requests/r1'] = { ...store['uhu-requests/r1'], state: 'cancelled' };
    expect(await refusal(call('helperU'))).toMatchObject({ code: 'failed-precondition' });
  });

  it('deletes its own room when the request was cancelled while the room was being created', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/createRoom')) {
        store['uhu-requests/r1'] = { ...store['uhu-requests/r1'], state: 'cancelled' };
        return json({ room_id: '!uhu:hs' });
      }
      return json({ user_id: '@bk2-bot:hs' });
    });
    expect(await refusal(call('helperU'))).toMatchObject({ code: 'failed-precondition' });
    expect(calls().some((c) => c.init?.method === 'DELETE' && c.url.includes('/_synapse/admin/v2/rooms/'))).toBe(true);
    expect(store['uhu-requests/r1']['matrixRoomId']).toBe('');
  });
});
