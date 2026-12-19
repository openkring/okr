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
  beforeEach(() => {
    state.claims = [];
    const normalized = normalizeCode(CODE);
    if (!normalized) throw new Error('test code is not valid');
    const db = new FakeFirestore();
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
});
