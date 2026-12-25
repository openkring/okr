import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ user: undefined as unknown, features: {} as Record<string, string[]> }));
vi.mock('firebase-admin/firestore', () => ({
  getFirestore: () => ({ collection: () => ({ doc: () => ({ get: async () => ({ data: () => state.user }) }) }) }),
}));
vi.mock('../contacts-dav/dav-auth', () => ({ tenantFeatures: async (_db: unknown, id: string) => new Set(state.features[id] ?? []) }));
vi.mock('../_gateway/gateway', () => ({ makeGatewayHandler: () => vi.fn() }));
vi.mock('../_gateway/adapters/air-traffic', () => ({ airTrafficAdapter: { secrets: [] } }));
vi.mock('../_shared/secure-call', () => ({ onSecureCall: (_n: string, _o: unknown, h: unknown) => h }));

import { assertAirTrafficAccess } from './air-traffic';

describe('assertAirTrafficAccess', () => {
  beforeEach(() => {
    state.user = { roles: { registered: true }, tenants: ['bka', 'bkg'] };
    state.features = { bkg: ['mobility'], scs: ['trip'] };
  });

  it('admits a registered user when one of their tenants has the block', async () => {
    await expect(assertAirTrafficAccess('u1')).resolves.toBeUndefined();
  });

  it('refuses a user whose tenants do not have the block', async () => {
    state.user = { roles: { registered: true, admin: true }, tenants: ['scs'] };
    await expect(assertAirTrafficAccess('u1')).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('refuses a login without a role, an unknown user and a missing login', async () => {
    state.user = { roles: {}, tenants: ['bkg'] };
    await expect(assertAirTrafficAccess('u1')).rejects.toMatchObject({ code: 'permission-denied' });
    state.user = undefined;
    await expect(assertAirTrafficAccess('u1')).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(assertAirTrafficAccess(undefined)).rejects.toMatchObject({ code: 'unauthenticated' });
  });
});
