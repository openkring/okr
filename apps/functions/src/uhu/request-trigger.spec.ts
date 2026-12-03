import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn(), FieldValue: {} }));
vi.mock('firebase-admin/auth', () => ({ getAuth: vi.fn() }));
vi.mock('firebase-functions/params', () => ({ defineSecret: (name: string) => ({ name, value: () => 'tok' }) }));
vi.mock('../srv/push', () => ({ pushToPersons: vi.fn(async () => ({ recipients: 1, sent: 1, failed: 0 })) }));

import { getFirestore } from 'firebase-admin/firestore';
import { pushToPersons } from '../srv/push';
import { fakeDb, type Store } from '../credit/testing/credit-fake-db';
import { handleUhuRequestWritten } from './request-trigger';

const req = (state: string) => ({
  tenants: ['scs'], level: '2ls', state, helperPersonKey: 'hP', requesterPersonKey: 'rP', helperName: 'Hans K.', requesterName: 'Rita M.',
  title: 'Chat', topicKey: 'login',
});
const snap = (data?: Record<string, unknown>) => ({ exists: data !== undefined, data: () => data });
const write = (before: string | undefined, after: string, actor: { authType?: string; authId?: string } = {}) => handleUhuRequestWritten({
  params: { id: 'r1' }, data: { before: snap(before ? req(before) : undefined), after: snap(req(after)) }, ...actor,
} as never);

describe('onUhuRequestWritten', () => {
  let store: Store;
  beforeEach(() => {
    store = {
      'uhu-requests/r1/private/contact': { helperContact: 'x' },
      'users/uReq': { personKey: 'rP' }, 'users/uHelp': { personKey: 'hP' }, 'users/uOther': { personKey: 'zP' },
    };
    vi.mocked(getFirestore).mockReturnValue(fakeDb(store));
    vi.mocked(pushToPersons).mockClear();
  });

  it.each(['declined', 'cancelled', 'expired', 'closed'])('deletes the contact on a transition into %s', async (state) => {
    store['uhu-requests/r1/private/contact'] = { helperContact: 'x' };
    await write('requested', state);
    expect(store['uhu-requests/r1/private/contact']).toBeUndefined();
  });

  it('keeps the contact on accepted and done, and ignores an unchanged state', async () => {
    await write('requested', 'accepted');
    await write('accepted', 'done');
    await write('done', 'done');
    expect(store['uhu-requests/r1/private/contact']).toBeDefined();
  });

  it('pushes the requester on declined with the helper list of the topic, the helper on cancelled', async () => {
    await write('requested', 'declined');
    expect(vi.mocked(pushToPersons).mock.calls[0][0]).toEqual(['rP']);
    expect(vi.mocked(pushToPersons).mock.calls[0][1].url).toBe('/private/uhu/helpers?topic=login');
    await write('accepted', 'cancelled');
    expect(vi.mocked(pushToPersons).mock.calls[1][0]).toEqual(['hP']);
  });

  it('pushes only the requester when the helper marks done', async () => {
    await write('accepted', 'done', { authType: 'unknown', authId: 'uHelp' });
    expect(vi.mocked(pushToPersons).mock.calls.map((c) => c[0])).toEqual([['rP']]);
    expect(vi.mocked(pushToPersons).mock.calls[0][1].body).toContain('Hans K. hat');
  });

  it('pushes only the helper when the requester marks done', async () => {
    await write('accepted', 'done', { authType: 'unknown', authId: 'uReq' });
    expect(vi.mocked(pushToPersons).mock.calls.map((c) => c[0])).toEqual([['hP']]);
    expect(vi.mocked(pushToPersons).mock.calls[0][1].body).toContain('Rita M. hat');
  });

  it('pushes both parties with a neutral text for an unknown actor', async () => {
    await write('accepted', 'done', { authType: 'unknown', authId: 'uOther' });
    await write('accepted', 'done', { authType: 'unknown', authId: 'nobody' });
    await write('accepted', 'done', { authType: 'unauthenticated' });
    await write('accepted', 'done');
    const calls = vi.mocked(pushToPersons).mock.calls;
    expect(calls.map((c) => c[0])).toEqual([['hP'], ['rP'], ['hP'], ['rP'], ['hP'], ['rP'], ['hP'], ['rP']]);
    expect(calls[0][1].body).not.toContain('Hans K.');
  });

  it('pushes the requester on expired, nobody on accepted', async () => {
    await write('requested', 'expired');
    await write('requested', 'accepted');
    expect(vi.mocked(pushToPersons).mock.calls.map((c) => c[0])).toEqual([['rP']]);
  });
});
