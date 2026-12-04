import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn(), FieldValue: {} }));
vi.mock('firebase-admin/auth', () => ({ getAuth: vi.fn() }));
vi.mock('firebase-functions/params', () => ({ defineSecret: (name: string) => ({ name, value: () => 'tok' }) }));
vi.mock('../srv/push', () => ({ pushToPersons: vi.fn(async () => ({ recipients: 1, sent: 1, failed: 0 })) }));

import { getFirestore } from 'firebase-admin/firestore';
import { pushToPersons } from '../srv/push';
import { fakeDb, type Store } from '../credit/testing/credit-fake-db';
import { handleUhuLibraryWritten } from './library-trigger';

const snap = (data?: Record<string, unknown>) => ({ exists: data !== undefined, data: () => data });
const write = (before: string | undefined, after: string | undefined) => handleUhuLibraryWritten({
  params: { id: 'e1' },
  data: { before: snap(before ? { state: before, title: 'T' } : undefined), after: snap(after ? { state: after, title: 'T' } : undefined) },
} as never);

describe('onUhuLibraryWritten', () => {
  let store: Store;
  beforeEach(() => {
    store = {
      'users/op': { tenants: ['bka'], roles: { admin: true }, personKey: 'opP' },
      'users/m1': { tenants: ['scs'], roles: { uhuModerator: true }, personKey: 'm1P' },
      'users/m2': { tenants: ['kring'], roles: { uhuModerator: true }, personKey: 'm2P' },
      'users/adm': { tenants: ['scs'], roles: { admin: true }, personKey: 'admP' },
    };
    vi.mocked(getFirestore).mockReturnValue(fakeDb(store));
    vi.mocked(pushToPersons).mockClear();
  });

  it.each([['draft'], [undefined]])('pushes every moderator on a transition from %s into review, per tenant of the recipient', async (before) => {
    await write(before, 'review');
    const calls = vi.mocked(pushToPersons).mock.calls;
    const byTenant = Object.fromEntries(calls.map((c) => [c[1].tenantId, c[0]]));
    expect(byTenant).toEqual({ bka: ['opP'], scs: ['m1P'], kring: ['m2P'] });
    expect(calls[0][1]).toMatchObject({ type: 'uhu', title: 'Neuer Beitrag zur Prüfung', url: '/private/uhu/moderation' });
  });

  it('does nothing when the entry stays in review, leaves it, or is deleted', async () => {
    await write('review', 'review');
    await write('review', 'published');
    await write('published', undefined);
    await write('draft', 'draft');
    expect(pushToPersons).not.toHaveBeenCalled();
  });

  it('never throws when a push fails', async () => {
    vi.mocked(pushToPersons).mockRejectedValue(new Error('fcm down'));
    await expect(write('draft', 'review')).resolves.toBeUndefined();
  });
});
