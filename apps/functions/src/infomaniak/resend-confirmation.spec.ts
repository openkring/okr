import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  docs: {} as Record<string, Record<string, unknown>>,
  client: { listRedirections: vi.fn(), resendConfirmation: vi.fn() },
}));
vi.mock('firebase-admin/firestore', () => ({
  getFirestore: () => ({
    collection: (c: string) => ({ doc: (id: string) => ({ get: async () => ({ data: () => h.docs[`${c}/${id}`] }) }) }),
  }),
}));
vi.mock('./infomaniak-client', async (orig) => ({ ...(await orig<typeof import('./infomaniak-client')>()), createInfomaniakClient: () => h.client }));

import { InfomaniakError } from './infomaniak-client';
import { resendMailAliasConfirmation } from './resend-confirmation';

const call = (data: unknown, uid = 'u1') =>
  (resendMailAliasConfirmation as unknown as { run: (r: unknown) => Promise<unknown> }).run({ data, auth: { uid }, app: { appId: 'x' } });

beforeEach(() => {
  vi.clearAllMocks();
  h.docs = {
    'users/u1': { roles: { admin: true }, tenants: ['t'] },
    'users/reg': { roles: { registered: true }, tenants: ['t'] },
    'users/other': { roles: { admin: true }, tenants: ['x'] },
    'mailAliases/responsibility_r1': { tenants: ['t'], providerId: '9', unconfirmedCount: 2 },
    'mailAliases/responsibility_r2': { tenants: ['t'], providerId: '9', unconfirmedCount: 0 },
    'app-config/t': { mailHostingId: '4711' },
  };
});

describe('resendMailAliasConfirmation', () => {
  it('rejects a registered user with permission-denied', async () => {
    await expect(call({ aliasKey: 'responsibility_r1' }, 'reg')).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('answers not-found for an alias of another tenant', async () => {
    await expect(call({ aliasKey: 'responsibility_r1' }, 'other')).rejects.toMatchObject({ code: 'not-found' });
  });

  it('resends once and reports the unconfirmed targets', async () => {
    h.client.listRedirections.mockResolvedValue([{ id: '9', address: 'a@club.ch', targets: [{ email: 'a', confirmed: true }, { email: 'b', confirmed: false }, { email: 'c', confirmed: false }] }]);
    await expect(call({ aliasKey: 'responsibility_r1' })).resolves.toEqual({ resent: 2 });
    expect(h.client.resendConfirmation).toHaveBeenCalledWith('4711', '9');
  });

  it('makes no provider call when nothing is unconfirmed', async () => {
    await expect(call({ aliasKey: 'responsibility_r2' })).resolves.toEqual({ resent: 0 });
    expect(h.client.listRedirections).not.toHaveBeenCalled();
  });

  it('answers not-found for an alias row with more than one tenant', async () => {
    h.docs['mailAliases/responsibility_r1'] = { tenants: ['a', 't'], providerId: '9', unconfirmedCount: 1 };
    await expect(call({ aliasKey: 'responsibility_r1' })).rejects.toMatchObject({ code: 'not-found' });
    expect(h.client.listRedirections).not.toHaveBeenCalled();
  });

  it('does not pass the provider message on to the caller', async () => {
    h.client.listRedirections.mockRejectedValue(new InfomaniakError('secret@club.ch is bad', 422, false, false));
    const err = await call({ aliasKey: 'responsibility_r1' }).catch((e) => e);
    expect(err.code).toBe('unavailable');
    expect(err.message).not.toContain('secret@club.ch');
  });
});
