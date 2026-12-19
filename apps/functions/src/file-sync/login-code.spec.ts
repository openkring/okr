import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from '../security/testing/firestore-fake';

// The file-sync login code proves nothing about the person: its token must carry no `authProof` (spec 1.228, Plan F).
const state = vi.hoisted(() => ({ db: undefined as unknown, claims: [] as (object | undefined)[] }));

vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => state.db,
}));
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({
    getUser: async () => ({ disabled: false, email: 'admin@example.org' }),
    createCustomToken: async (uid: string, claims?: object) => { state.claims.push(claims); return `token-${uid}`; },
  }),
}));
vi.mock('firebase-admin/app-check', () => ({ getAppCheck: () => ({ createToken: async () => ({ token: 'ac', ttlMillis: 1000 }) }) }));
const block = vi.hoisted(() => ({ blocked: false, checks: [] as Record<string, unknown>[] }));
vi.mock('../security/sign-in-block', () => ({
  isSignInBlocked: async (s: Record<string, unknown>) => { block.checks.push(s); return block.blocked; },
}));
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../publicApi/rateLimit', () => ({
  checkRateLimit: async () => ({ allowed: true, unavailable: false }),
  refundRateLimit: async () => undefined,
}));
vi.mock('../forms/client-ip', () => ({ trustedClientIp: () => '203.0.113.7' }));
vi.mock('./mint-app-check-token', () => ({ FILE_SYNC_APP_ID: 'app' }));

import { codeId, normalizeCode } from './login-code.logic';
import { redeemFileSyncLoginCode } from './login-code';

const CODE = 'ABCD-EFGH-JKMN';

describe('redeemFileSyncLoginCode', () => {
  let db: FakeFirestore;
  const redeem = (tenantId = 'scs'): Promise<{ customToken: string }> => redeemFileSyncLoginCode.run({
    data: { code: CODE, tenantId }, rawRequest: { headers: { 'user-agent': 'UA' }, socket: {} },
  } as never) as Promise<{ customToken: string }>;

  beforeEach(() => {
    state.claims = [];
    block.blocked = false;
    block.checks = [];
    const normalized = normalizeCode(CODE);
    if (!normalized) throw new Error('test code is not valid');
    db = new FakeFirestore();
    db.seed(`file-sync-login-codes/${codeId(normalized)}`, { uid: 'u1', tenantId: 'scs', expiresAt: Date.now() + 60_000 });
    db.seed('users/u1', { tenants: ['scs'], roles: { admin: true } });
    state.db = db;
  });

  it('mints the token without an authProof claim', async () => {
    const answer = await redeemFileSyncLoginCode.run({
      data: { code: CODE, tenantId: 'scs' }, rawRequest: { headers: {}, socket: {} },
    } as never) as { customToken: string };
    expect(answer.customToken).toBe('token-u1');
    expect(state.claims).toHaveLength(1);
    expect(state.claims[0] ?? {}).not.toHaveProperty('authProof');
  });

  it('refuses a blocked sign-in with permission-denied and keeps the code for after «Einmal erlauben»', async () => {
    block.blocked = true;
    await expect(redeem()).rejects.toMatchObject({ code: 'permission-denied' });
    expect(state.claims).toEqual([]);
    expect(block.checks).toEqual([{ uid: 'u1', ip: '203.0.113.7', userAgent: 'UA', method: 'fileSync', user: { tenants: ['scs'], roles: { admin: true } } }]);
    block.blocked = false;
    expect((await redeem()).customToken).toBe('token-u1');
    await expect(redeem()).rejects.toMatchObject({ code: 'not-found' }); // still single use
  });

  it('does not ask about a code of another tenant, an expired one or a missing user, and uses it up', async () => {
    await expect(redeem('kwa')).rejects.toMatchObject({ code: 'not-found' });
    const path = `file-sync-login-codes/${codeId(normalizeCode(CODE) ?? '')}`;
    db.seed(path, { uid: 'u1', tenantId: 'scs', expiresAt: Date.now() - 1 });
    await expect(redeem()).rejects.toMatchObject({ code: 'deadline-exceeded' });
    db.seed(path, { uid: 'gone', tenantId: 'scs', expiresAt: Date.now() + 60_000 });
    await expect(redeem()).rejects.toMatchObject({ code: 'permission-denied' });
    expect(block.checks).toEqual([]);
    expect(db.ids('file-sync-login-codes')).toEqual([]);
  });
});
