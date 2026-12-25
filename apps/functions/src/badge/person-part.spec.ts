import { beforeEach, describe, expect, it, vi } from 'vitest';

const fx = vi.hoisted(() => ({ accounts: [] as unknown[], setBadgePart: vi.fn() }));

vi.mock('./ledger', () => ({ setBadgePart: fx.setBadgePart }));
vi.mock('../srv/push', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../srv/push')>()),
  accountsInTenant: async () => fx.accounts,
}));

import { setBadgePartForPerson } from './person-part';

describe('setBadgePartForPerson', () => {
  beforeEach(() => fx.setBadgePart.mockReset().mockResolvedValue(undefined));

  it('writes 0 for the source an account switched off, each part by its own switch', async () => {
    const roles = { registered: true };
    fx.accounts = [
      { uid: 'noTask', roles, settings: { notifications: { task: [] } } },
      { uid: 'noInvitation', roles, settings: { notifications: { invitation: ['email'] } } },
    ];
    await setBadgePartForPerson('p', 'scs', 'tasks', async () => 3, 'test');
    await setBadgePartForPerson('p', 'scs', 'invitations', async () => 2, 'test');
    expect(fx.setBadgePart.mock.calls).toEqual([
      ['noTask', 'tasks', 0], ['noInvitation', 'tasks', 3],
      ['noTask', 'invitations', 2], ['noInvitation', 'invitations', 0],
    ]);
  });
});
