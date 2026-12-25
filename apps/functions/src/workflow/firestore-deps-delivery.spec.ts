import { beforeEach, describe, expect, it, vi } from 'vitest';

// deliveryChannelsFor against a mocked Firestore: which document decides, and what a failed read does.
const fx = vi.hoisted(() => ({
  users: [] as Record<string, unknown>[],
  config: undefined as Record<string, unknown> | undefined,
  fail: false,
}));

vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => ({
    collection: () => ({
      where: () => ({
        get: async () => {
          if (fx.fail) throw new Error('unavailable');
          return { docs: fx.users.map((data) => ({ data: () => data })) };
        },
      }),
      doc: () => ({ get: async () => ({ data: () => fx.config }) }),
    }),
  }),
}));

import { createFirestoreDeps } from './firestore-deps';

describe('deliveryChannelsFor', () => {
  beforeEach(() => {
    fx.users = [];
    fx.config = undefined;
    fx.fail = false;
  });

  it('takes the account of this tenant', async () => {
    fx.users = [
      { tenants: ['kwa'], notifications: { fileTransfer: ['email'] } },
      { tenants: ['scs'], notifications: { fileTransfer: [] } },
    ];
    expect(await createFirestoreDeps().deliveryChannelsFor('p1', 'scs', 'fileTransfer')).toEqual([]);
  });

  it('takes the tenant config without an account in the tenant', async () => {
    fx.users = [{ tenants: ['kwa'], notifications: { news: [] } }];
    fx.config = { notifications: { news: ['post'] } };
    expect(await createFirestoreDeps().deliveryChannelsFor('p1', 'scs', 'news')).toEqual(['post']);
  });

  it('still delivers without an account when the tenant switched news off for new accounts', async () => {
    fx.config = { notifications: { news: [] } };
    expect(await createFirestoreDeps().deliveryChannelsFor('p1', 'scs', 'news')).toEqual(['email', 'chat']);
  });

  it('keeps news off for an account that switched it off', async () => {
    fx.users = [{ tenants: ['scs'], notifications: { news: [] } }];
    fx.config = { notifications: { news: ['post'] } };
    expect(await createFirestoreDeps().deliveryChannelsFor('p1', 'scs', 'news')).toEqual([]);
  });

  it('delivers over the default channels when the settings cannot be read', async () => {
    fx.fail = true;
    expect(await createFirestoreDeps().deliveryChannelsFor('p1', 'scs', 'news')).toEqual(['email', 'chat']);
  });
});
