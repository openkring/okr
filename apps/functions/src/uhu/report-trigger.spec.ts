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
    expect(vi.mocked(pushToPersons).mock.calls[0][1]).toMatchObject({ source: 'uhu', type: 'uhu', url: '/private/uhu/moderation', channelId: 'uhu-report-r1' });
  });

  it('pushes a moderator even when no operator admin exists', async () => {
    delete store['users/op'];
    await handleUhuReportCreated({ params: { id: 'r1' }, data: { data: () => ({ target: 'helper' }) } });
    expect(vi.mocked(pushToPersons).mock.calls.map((c) => c[0])).toEqual([['m1P']]);
  });

  it('one tenant whose push throws does not skip the others, and is not reported as «no moderator»', async () => {
    const { logger } = await import('firebase-functions/v2');
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.mocked(pushToPersons).mockImplementation(async (_keys, payload) => {
      if (payload.tenantId === 'bka') throw new Error('fcm down');
      return { recipients: 1, sent: 1, failed: 0 };
    });
    await handleUhuReportCreated({ params: { id: 'r1' }, data: { data: () => ({ target: 'entry' }) } });
    expect(vi.mocked(pushToPersons).mock.calls.map((c) => c[1].tenantId).sort()).toEqual(['bka', 'scs']);
    expect(warn.mock.calls.map((c) => String(c[0])).join('\n')).not.toContain('no moderator');
    expect(warn.mock.calls.some((c) => String(c[0]).includes('push failed for tenant bka'))).toBe(true);
    warn.mockRestore();
    vi.mocked(pushToPersons).mockReset();
    vi.mocked(pushToPersons).mockResolvedValue({ recipients: 1, sent: 1, failed: 0 });
  });

  it('mails only the operator admins, not a plain moderator', async () => {
    const { sendMarketplaceMail } = await import('../marketplace/mail');
    vi.mocked(sendMarketplaceMail).mockClear();
    await handleUhuReportCreated({ params: { id: 'r1' }, data: { data: () => ({ target: 'entry' }) } });
    expect(vi.mocked(sendMarketplaceMail).mock.calls.map((c) => c[2].to)).toEqual(['opP@x.test']);
  });
});
