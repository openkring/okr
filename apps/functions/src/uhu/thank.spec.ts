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
import { handleThankUhuHelp } from './thank';

const json = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 400, json: async () => body, text: async () => JSON.stringify(body) });
const seed = (): Store => ({
  'users/req': { tenants: ['scs'], personKey: 'reqP' },
  'users/helperU': { tenants: ['p13'], personKey: 'helperP' },
  'app-config/scs': {},
  'app-config/p13': {},
  'uhu-helpers/helperP': { tenants: ['uhu'], personKey: 'helperP', thanksCount: 2 },
  'uhu-requests/r1': {
    tenants: ['uhu'], level: '1ls', helperKey: 'helperP', helperPersonKey: 'helperP', requesterPersonKey: 'reqP',
    requesterName: 'Rita M.', title: 'Chat', state: 'done', thankedAt: '', matrixRoomId: '!dm:hs',
  },
});
const thank = (uid: string, note = 'Merci!') => handleThankUhuHelp({ auth: { uid }, data: { key: 'r1', note } } as never);

async function refusal(p: Promise<unknown>): Promise<{ code: string; message: string }> {
  try { await p; } catch (e) { return { code: (e as { code: string }).code, message: (e as Error).message }; }
  throw new Error('expected a refusal');
}

describe('thankUhuHelp', () => {
  const fetchMock = vi.fn();
  let store: Store;
  beforeEach(() => {
    store = seed();
    vi.mocked(getFirestore).mockReturnValue(fakeDb(store));
    vi.mocked(pushToPersons).mockClear();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockImplementation(async () => json({ event_id: '$e', user_id: '@bk2-bot:hs' }));
  });
  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
  });

  it('increments thanksCount once, sets thankedAt, posts the note into the DM and pushes the helper', async () => {
    expect(await thank('req')).toEqual({ ok: true });
    expect(store['uhu-helpers/helperP']['thanksCount']).toBe(3);
    expect(store['uhu-requests/r1']['thankedAt']).toMatch(/^\d{14}$/);
    const sent = fetchMock.mock.calls.find(([url]) => String(url).includes('/rooms/!dm%3Ahs/send/m.room.message/'));
    expect(JSON.parse((sent![1] as RequestInit).body as string).body).toContain('Merci!');
    expect(vi.mocked(pushToPersons).mock.calls[0][0]).toEqual(['helperP']);
  });

  it('refuses a second thanks', async () => {
    await thank('req');
    expect(await refusal(thank('req'))).toMatchObject({ code: 'failed-precondition', message: 'alreadyThanked' });
    expect(store['uhu-helpers/helperP']['thanksCount']).toBe(3);
  });

  it('refuses the helper and an unfinished request', async () => {
    expect(await refusal(thank('helperU'))).toMatchObject({ code: 'permission-denied' });
    store['uhu-requests/r1'] = { ...store['uhu-requests/r1'], state: 'accepted' };
    expect(await refusal(thank('req'))).toMatchObject({ code: 'failed-precondition' });
    expect(store['uhu-helpers/helperP']['thanksCount']).toBe(2);
  });

  it('refuses a note over 200 characters', async () => {
    expect(await refusal(thank('req', 'x'.repeat(201)))).toMatchObject({ code: 'invalid-argument' });
  });
});
