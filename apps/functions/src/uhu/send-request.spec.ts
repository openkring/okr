import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-admin/firestore', () => ({
  getFirestore: vi.fn(),
  FieldValue: { increment: (operand: number) => ({ methodName: 'FieldValue.increment', operand }) },
}));
vi.mock('firebase-admin/auth', () => ({ getAuth: vi.fn() }));
vi.mock('firebase-functions/params', () => ({ defineSecret: (name: string) => ({ name, value: () => `secret-${name}` }) }));
vi.mock('../srv/push', () => ({ pushToPersons: vi.fn(async () => ({ recipients: 1, sent: 1, failed: 0 })) }));
vi.mock('./mail', () => ({ mailNewRequest: vi.fn(async () => true) }));

import { getFirestore } from 'firebase-admin/firestore';
import { pushToPersons } from '../srv/push';
import { mailNewRequest } from './mail';
import { fakeDb, type Store } from '../credit/testing/credit-fake-db';
import { handleSendUhuRequest } from './send-request';

const helper1ls = {
  tenants: ['uhu'], level: '1ls', personKey: 'helperP', displayName: 'Hanna H.', homeTenant: 'p13',
  channels: ['email', 'call'], isPaused: false, isArchived: false, topicKeys: ['chat'],
};
const seed = (): Store => ({
  'users/req': { tenants: ['scs'], personKey: 'reqP' },
  'users/helperU': { tenants: ['p13'], personKey: 'helperP' },
  'users/cmsUser': { tenants: ['cms1'], personKey: 'cmsP' },
  'app-config/scs': {},
  'app-config/p13': { enabledFeatures: ['uhu', 'cms'] },
  'app-config/cms1': { enabledFeatures: ['cms'] },
  'persons/reqP': { firstName: 'Rita', lastName: 'Muster' },
  'uhu-helpers/helperP': helper1ls,
  'uhu-helpers/p13.helper2': { ...helper1ls, tenants: ['p13'], level: '2ls', personKey: 'helper2' },
});
const call = (uid: string, data: Record<string, unknown>) => handleSendUhuRequest({ auth: { uid }, data } as never);
const valid = { helperKey: 'helperP', topicKey: 'chat', title: 'Chat einrichten', description: 'Wie geht das?', preferredChannels: ['chat', 'email'], allowsScreenSharing: true };

async function refusal(p: Promise<unknown>): Promise<{ code: string; message: string }> {
  try { await p; } catch (e) { return { code: (e as { code: string }).code, message: (e as Error).message }; }
  throw new Error('expected a refusal');
}

describe('sendUhuRequest', () => {
  let store: Store;
  beforeEach(() => {
    store = seed();
    vi.mocked(getFirestore).mockReturnValue(fakeDb(store));
    vi.mocked(pushToPersons).mockClear();
    vi.mocked(mailNewRequest).mockClear();
  });
  const requests = () => Object.entries(store).filter(([p]) => p.startsWith('uhu-requests/'));

  it('refuses a requester with 3 open requests (tooManyOpen)', async () => {
    for (const [i, state] of ['requested', 'accepted', 'requested'].entries()) {
      store[`uhu-requests/open${i}`] = { requesterPersonKey: 'reqP', helperPersonKey: 'x', state };
    }
    store['uhu-requests/old'] = { requesterPersonKey: 'reqP', helperPersonKey: 'x', state: 'closed' };
    expect(await refusal(call('req', valid))).toMatchObject({ code: 'failed-precondition', message: 'tooManyOpen' });
    expect(requests()).toHaveLength(4);
  });

  it('refuses a 2LS request to a helper of another tenant (otherTenant)', async () => {
    expect(await refusal(call('req', { ...valid, helperKey: 'p13.helper2' }))).toMatchObject({ code: 'failed-precondition', message: 'otherTenant' });
  });

  it('counts the helper\'s open requests server-side (helperFull)', async () => {
    for (let i = 0; i < 10; i++) store[`uhu-requests/h${i}`] = { requesterPersonKey: `r${i}`, helperPersonKey: 'helperP', state: 'requested' };
    expect(await refusal(call('req', { ...valid, helperOpen: 0 }))).toMatchObject({ code: 'failed-precondition', message: 'helperFull' });
  });

  it('writes a valid 1LS request with server-set tenants, names and channels, and tells the helper once', async () => {
    const { key } = await call('req', {
      ...valid, tenants: ['scs'], requesterName: 'Fake', helperName: 'Fake', state: 'accepted', matrixRoomId: '!x', requesterTenant: '',
    });
    const doc = store[`uhu-requests/${key}`];
    expect(doc).toMatchObject({
      tenants: ['uhu'], level: '1ls', state: 'requested', helperKey: 'helperP', helperPersonKey: 'helperP',
      helperName: 'Hanna H.', requesterPersonKey: 'reqP', requesterName: 'Rita M.', requesterTenant: '',
      title: 'Chat einrichten', preferredChannels: ['email'], allowsScreenSharing: true, matrixRoomId: '', thankedAt: '',
    });
    expect(doc['createdAt']).toMatch(/^\d{14}$/);
    expect(pushToPersons).toHaveBeenCalledTimes(1);
    expect(vi.mocked(pushToPersons).mock.calls[0][0]).toEqual(['helperP']);
    expect(vi.mocked(pushToPersons).mock.calls[0][1]).toMatchObject({ tenantId: 'p13', title: 'Neue Anfrage: Chat einrichten' });
    expect(mailNewRequest).toHaveBeenCalledTimes(1);
  });

  it('stores the requester club only when shown, and a 2LS request in the club tenant', async () => {
    store['uhu-helpers/scs.helper3'] = { ...helper1ls, tenants: ['scs'], level: '2ls', personKey: 'helper3' };
    const { key } = await call('req', { ...valid, helperKey: 'scs.helper3', requesterTenant: 'gvs' });
    expect(store[`uhu-requests/${key}`]).toMatchObject({ tenants: ['scs'], level: '2ls', requesterTenant: 'scs' });
  });

  it('refuses a caller whose tenant has UHU off', async () => {
    expect(await refusal(call('cmsUser', valid))).toMatchObject({ code: 'permission-denied' });
    expect(requests()).toHaveLength(0);
  });

  it('refuses a request to oneself and a too short title', async () => {
    store['users/helperU'] = { tenants: ['scs'], personKey: 'helperP' };
    expect(await refusal(call('helperU', valid))).toMatchObject({ code: 'failed-precondition', message: 'self' });
    expect(await refusal(call('req', { ...valid, title: ' a ' }))).toMatchObject({ code: 'invalid-argument' });
  });
});
