import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn(), FieldValue: {} }));
vi.mock('firebase-admin/auth', () => ({ getAuth: vi.fn() }));
vi.mock('firebase-functions/params', () => ({ defineSecret: (name: string) => ({ name, value: () => 'tok' }) }));

import { getFirestore } from 'firebase-admin/firestore';
import { fakeDb, type Store } from '../credit/testing/credit-fake-db';
import { ensureTenantAdminHelpers, syncAdminHelpers } from './admin-helpers';

const admin = (tenant: string, personKey: string, isAdmin = true) => ({ tenants: [tenant], personKey, roles: { admin: isAdmin } });

describe('ensureUhuAdminHelpers', () => {
  let store: Store;
  beforeEach(() => {
    store = {
      'app-config/scs': {},
      'app-config/p13': { enabledFeatures: ['cms'] },
      'persons/p1': { firstName: 'Bruno', lastName: 'Kaiser' },
      'persons/p2': { firstName: 'Anna', lastName: '' },
    };
    vi.mocked(getFirestore).mockReturnValue(fakeDb(store));
  });

  it('creates the default 2LS profile for a new admin of a tenant without enabledFeatures', async () => {
    await syncAdminHelpers(undefined, admin('scs', 'p1'));
    expect(store['uhu-helpers/scs.p1']).toMatchObject({
      tenants: ['scs'], level: '2ls', personKey: 'p1', displayName: 'Bruno K.', isDefault2ls: true, topicKeys: [], channels: ['chat'], isPaused: false,
    });
    expect(store['uhu-helpers/scs.p1']['okey']).toBeUndefined();
  });

  it('gives a tenant without the uhu block nothing', async () => {
    await syncAdminHelpers(undefined, admin('p13', 'p1'));
    expect(Object.keys(store).filter((k) => k.startsWith('uhu-helpers/'))).toHaveLength(0);
  });

  it('leaves an existing (paused or edited) profile as it is', async () => {
    store['uhu-helpers/scs.p1'] = { personKey: 'p1', isDefault2ls: true, isPaused: true, displayName: 'Chosen', topicKeys: ['a'] };
    await syncAdminHelpers(undefined, admin('scs', 'p1'));
    expect(store['uhu-helpers/scs.p1']).toEqual({ personKey: 'p1', isDefault2ls: true, isPaused: true, displayName: 'Chosen', topicKeys: ['a'] });
  });

  it('exits early when roles.admin, tenants and personKey did not change', async () => {
    const user = { ...admin('scs', 'p1'), lastLogin: 1 };
    await syncAdminHelpers(user, { ...user, lastLogin: 2 });
    expect(store['uhu-helpers/scs.p1']).toBeUndefined();
  });

  it('pauses a default profile when the admin role is removed, but not a self-made one', async () => {
    store['uhu-helpers/scs.p1'] = { personKey: 'p1', isDefault2ls: true, isPaused: false };
    store['uhu-helpers/scs.p2'] = { personKey: 'p2', isDefault2ls: false, isPaused: false };
    await syncAdminHelpers(admin('scs', 'p1'), admin('scs', 'p1', false));
    await syncAdminHelpers(admin('scs', 'p2'), admin('scs', 'p2', false));
    expect(store['uhu-helpers/scs.p1']['isPaused']).toBe(true);
    expect(store['uhu-helpers/scs.p2']['isPaused']).toBe(false);
  });

  it('skips the operator tenant and never writes users', async () => {
    await syncAdminHelpers(undefined, admin('bka', 'p1'));
    expect(Object.keys(store).filter((k) => k.startsWith('uhu-helpers/'))).toHaveLength(0);
    expect(Object.keys(store).filter((k) => k.startsWith('users/'))).toHaveLength(0);
  });

  it('creates profiles for all admins of a tenant that just got UHU', async () => {
    store['users/a'] = admin('scs', 'p1');
    store['users/b'] = admin('scs', 'p2');
    store['users/c'] = admin('scs', 'p3', false);
    store['users/d'] = admin('other', 'p1');
    expect(await ensureTenantAdminHelpers('scs')).toBe(2);
    expect(Object.keys(store).filter((k) => k.startsWith('uhu-helpers/')).sort()).toEqual(['uhu-helpers/scs.p1', 'uhu-helpers/scs.p2']);
    expect(await ensureTenantAdminHelpers('scs')).toBe(0);
  });
});
