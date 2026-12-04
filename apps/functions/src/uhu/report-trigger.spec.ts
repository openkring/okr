import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn(), FieldValue: {} }));
vi.mock('firebase-admin/auth', () => ({ getAuth: vi.fn() }));
vi.mock('firebase-functions/params', () => ({ defineSecret: (name: string) => ({ name, value: () => 'tok' }) }));
vi.mock('../srv/push', () => ({ pushToPersons: vi.fn(async () => ({ recipients: 1, sent: 1, failed: 0 })) }));
vi.mock('../marketplace/mail', () => ({
  mailContext: vi.fn(async () => ({ appDomain: 'x.test', from: 'f' })),
  sendMarketplaceMail: vi.fn(async () => undefined),
  subjectLine: (s: string) => s,
}));
vi.mock('../workflow/firestore-deps', () => ({ createFirestoreDeps: () => ({ emailFor: async (p: string) => `${p}@x.test` }) }));

import { getFirestore } from 'firebase-admin/firestore';
import { pushToPersons } from '../srv/push';
import { fakeDb, type Store } from '../credit/testing/credit-fake-db';
import { handleUhuReportCreated } from './report-trigger';

describe('onUhuReportCreated', () => {
  let store: Store;
  beforeEach(() => {
    store = {
      'users/op': { tenants: ['bka'], roles: { admin: true }, personKey: 'opP' },
      'users/m1': { tenants: ['scs'], roles: { uhuModerator: true }, personKey: 'm1P' },
      'users/adm': { tenants: ['scs'], roles: { admin: true }, personKey: 'admP' },
    };
    vi.mocked(getFirestore).mockReturnValue(fakeDb(store));
    vi.mocked(pushToPersons).mockClear();
  });

  it('pushes the operator admins and the moderators, each in their own tenant, never a plain tenant admin', async () => {
    await handleUhuReportCreated({ params: { id: 'r1' }, data: { data: () => ({ target: 'entry' }) } });
    const byTenant = Object.fromEntries(vi.mocked(pushToPersons).mock.calls.map((c) => [c[1].tenantId, c[0]]));
    expect(byTenant).toEqual({ bka: ['opP'], scs: ['m1P'] });
    expect(vi.mocked(pushToPersons).mock.calls[0][1]).toMatchObject({ type: 'uhu', url: '/private/uhu/moderation', channelId: 'uhu-report-r1' });
  });

  it('pushes a moderator even when no operator admin exists', async () => {
    delete store['users/op'];
    await handleUhuReportCreated({ params: { id: 'r1' }, data: { data: () => ({ target: 'helper' }) } });
    expect(vi.mocked(pushToPersons).mock.calls.map((c) => c[0])).toEqual([['m1P']]);
  });
});
