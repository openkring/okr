import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-admin/firestore', () => ({
  getFirestore: vi.fn(),
  FieldValue: { increment: (operand: number) => ({ methodName: 'FieldValue.increment', operand }) },
}));
vi.mock('firebase-admin/auth', () => ({ getAuth: vi.fn() }));
vi.mock('firebase-functions/params', () => ({ defineSecret: (name: string) => ({ name, value: () => `secret-${name}` }) }));

import { getFirestore } from 'firebase-admin/firestore';
import { fakeDb, type Store } from '../credit/testing/credit-fake-db';
import { handleGetUhuRequestState, handleRateUhuHelp } from './rate';

const request = {
  tenants: ['uhu'], level: '1ls', helperKey: 'helperP', helperPersonKey: 'helperP', requesterPersonKey: 'reqP',
  title: 'Chat', topicKey: 'chat', state: 'done', createdAt: '20261101100000',
};
const seed = (): Store => ({
  'users/req': { tenants: ['scs'], personKey: 'reqP' },
  'users/helperU': { tenants: ['p13'], personKey: 'helperP' },
  'app-config/scs': {},
  'app-config/p13': {},
  'uhu-requests/r1': { ...request },
});
const rate = (uid: string, data: Record<string, unknown> = { key: 'r1', stars: 4, text: 'Sehr hilfreich' }) =>
  handleRateUhuHelp({ auth: { uid }, data } as never);
const marker = createHash('sha256').update('r1secret-UHU_RATING_SECRET').digest('hex');

async function refusal(p: Promise<unknown>): Promise<{ code: string; message: string }> {
  try { await p; } catch (e) { return { code: (e as { code: string }).code, message: (e as Error).message }; }
  throw new Error('expected a refusal');
}

describe('rateUhuHelp', () => {
  let store: Store;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 15, 12, 0, 0));
    store = seed();
    vi.mocked(getFirestore).mockReturnValue(fakeDb(store));
  });
  afterEach(() => vi.useRealTimers());
  const queue = () => Object.entries(store).filter(([p]) => p.startsWith('uhu-rating-queue/'));

  it('writes an empty marker and one anonymous queue item, and never the request', async () => {
    const before = structuredClone(store['uhu-requests/r1']);
    expect(await rate('req')).toEqual({ ok: true });
    expect(store[`uhu-rated/${marker}`]).toEqual({});
    expect(queue()).toHaveLength(1);
    const item = queue()[0][1];
    expect(item).toEqual({ helperKey: 'helperP', tenants: ['uhu'], stars: 4, text: 'Sehr hilfreich', topicKey: 'chat', month: '2026-11', queuedAt: '20261115' });
    expect(item).not.toHaveProperty('requestKey');
    expect(item).not.toHaveProperty('requesterPersonKey');
    expect(store['uhu-requests/r1']).toEqual(before);
  });

  it('queues the rating of a 2LS request inside its club, never in the shared scope (final review item 1)', async () => {
    store['uhu-requests/r1'] = { ...request, tenants: ['scs'], level: '2ls', helperKey: 'scs.helperP' };
    await rate('req');
    expect(queue()[0][1]).toMatchObject({ helperKey: 'scs.helperP', tenants: ['scs'] });
  });

  it('refuses a second rating', async () => {
    await rate('req');
    expect(await refusal(rate('req'))).toMatchObject({ code: 'failed-precondition', message: 'alreadyRated' });
    expect(queue()).toHaveLength(1);
  });

  it('refuses the helper, an open request and invalid stars', async () => {
    expect(await refusal(rate('helperU'))).toMatchObject({ code: 'permission-denied' });
    expect(await refusal(rate('req', { key: 'r1', stars: 6, text: '' }))).toMatchObject({ code: 'invalid-argument' });
    store['uhu-requests/r1'] = { ...request, state: 'accepted' };
    expect(await refusal(rate('req'))).toMatchObject({ code: 'failed-precondition' });
    expect(queue()).toHaveLength(0);
  });

  it('getUhuRequestState tells the requester whether the request is rated, and nobody else', async () => {
    const state = (uid: string) => handleGetUhuRequestState({ auth: { uid }, data: { key: 'r1' } } as never);
    expect(await state('req')).toEqual({ isRated: false });
    await rate('req');
    expect(await state('req')).toEqual({ isRated: true });
    expect(await refusal(state('helperU'))).toMatchObject({ code: 'permission-denied' });
  });
});
