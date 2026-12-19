import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from '../security/testing/firestore-fake';

// The handoff token proves nothing about the person: it must carry no `authProof` (spec 1.228, Plan F).
const state = vi.hoisted(() => ({ db: undefined as unknown, claims: [] as (object | undefined)[] }));

vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => state.db,
}));
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({
    getUser: async () => ({ disabled: false }),
    createCustomToken: async (uid: string, claims?: object) => { state.claims.push(claims); return `token-${uid}`; },
  }),
}));
const block = vi.hoisted(() => ({ blocked: false, checks: [] as Record<string, unknown>[] }));
vi.mock('../security/sign-in-block', () => ({
  isSignInBlocked: async (s: Record<string, unknown>) => { block.checks.push(s); return block.blocked; },
}));
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../publicApi/rateLimit', () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock('./login-id', () => ({ tenantAppDomain: async () => 'app.tenant.example' }));
vi.mock('./login-tenants', () => ({ loginTenantsOf: () => [] }));
vi.mock('./login-with-login-id', () => ({ verifyPassword: async () => true, WEB_API_KEY: { value: () => 'key' } }));

import { handoffId } from './tenant-handoff.logic';
import { redeemTenantHandoff } from './tenant-handoff';

const CODE = 'A'.repeat(43);

describe('redeemTenantHandoff', () => {
  beforeEach(() => {
    state.claims = [];
    block.blocked = false;
    block.checks = [];
    const db = new FakeFirestore();
    db.seed(`tenant-handoffs/${handoffId(CODE)}`, { uid: 'u2', fromUid: 'u1', tenantId: 'scs', expiresAt: Date.now() + 60_000 });
    db.seed('users/u2', { tenants: ['scs'] });
    state.db = db;
  });

  it('mints the token without an authProof claim', async () => {
    const answer = await redeemTenantHandoff.run({ data: { code: CODE, tenantId: 'scs' }, app: {}, rawRequest: { headers: {} } } as never);
    expect(answer).toEqual({ token: 'token-u2', uid: 'u2' });
    expect(state.claims).toHaveLength(1);
    expect(state.claims[0] ?? {}).not.toHaveProperty('authProof');
  });

  it('refuses a blocked sign-in with permission-denied and mints no token', async () => {
    block.blocked = true;
    const request = { data: { code: CODE, tenantId: 'scs' }, app: {}, rawRequest: { headers: { 'x-forwarded-for': '203.0.113.7', 'user-agent': 'UA' } } };
    await expect(redeemTenantHandoff.run(request as never)).rejects.toMatchObject({ code: 'permission-denied' });
    expect(state.claims).toEqual([]);
    expect(block.checks).toEqual([{ uid: 'u2', ip: '203.0.113.7', userAgent: 'UA', method: 'handoff', user: { tenants: ['scs'] } }]);
  });

  it('does not ask about a code that is refused anyway', async () => {
    await expect(redeemTenantHandoff.run({ data: { code: CODE, tenantId: 'kwa' }, app: {}, rawRequest: { headers: {} } } as never)).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(block.checks).toEqual([]);
  });
});
