// Creating a CardDAV password needs a fresh sign-in (spec 1.228, Plan F); the other ops do not.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from '../security/testing/firestore-fake';

const state = vi.hoisted(() => ({ db: undefined as unknown, recorded: [] as unknown[] }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()), getFirestore: () => state.db,
}));
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../security/denials', () => ({ recordDenial: async (d: unknown) => { state.recorded.push(d); } }));
vi.mock('../security/credential-change', () => ({
  callerOriginOf: () => ({ ip: '', userAgent: '' }), recordPersistence: async (p: unknown) => { state.recorded.push(p); },
}));
vi.mock('./dav-auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./dav-auth')>()), tenantFeatures: async () => new Set(['contactsDav']),
}));

import { resetStepUpCache } from '../_shared/step-up';
import { CARDDAV_TOKENS, checkCarddavRequest, hashToken } from './dav-auth';
import { contactsDavAdmin } from './index';

const OLD = 'old-password';
const basic = `Basic ${Buffer.from(`anna@example.ch:${OLD}`).toString('base64')}`;
interface Status { hasToken: boolean; token?: string }
const run = (op: string, ageSeconds: number, uid = 'admin1'): Promise<Status> =>
  (contactsDavAdmin as unknown as { run: (r: unknown) => Promise<Status> }).run({
    auth: { uid, token: { auth_time: Date.now() / 1000 - ageSeconds, firebase: { sign_in_provider: 'password' } } },
    app: { appId: 'a' }, data: { tenantId: 'scs', op }, rawRequest: { headers: {}, ip: '203.0.113.5' },
  });
const oldPasswordWorks = async (): Promise<boolean> =>
  !!(await checkCarddavRequest(db as never, async () => new Set(['contactsDav']), basic));
const STALE = 3600;
let db: FakeFirestore;

beforeEach(() => {
  resetStepUpCache();
  state.recorded = [];
  db = new FakeFirestore();
  state.db = db;
  db.seed('security-counters/stepUp', { enforce: true });
  db.seed('users/admin1', { tenants: ['scs'], roles: { admin: true }, loginEmail: 'anna@example.ch' });
  db.seed('users/member1', { tenants: ['scs'], roles: { registered: true } });
  db.seed(`${CARDDAV_TOKENS}/${hashToken(OLD)}`, { uid: 'admin1', tenantId: 'scs', createdAt: '20261201', lastUsedAt: '' });
});

describe('contactsDavAdmin', () => {
  it('mint is refused with a stale sign-in, and the old password still works', async () => {
    await expect(run('mint', STALE)).rejects.toMatchObject({ code: 'failed-precondition', message: 'reauth-required' });
    expect(db.ids(CARDDAV_TOKENS)).toEqual([hashToken(OLD)]);
    expect(state.recorded).toEqual([]);
    expect(await oldPasswordWorks()).toBe(true);
  });

  it('mint replaces the password after a fresh sign-in', async () => {
    const { token } = await run('mint', 10);
    expect(db.ids(CARDDAV_TOKENS)).toEqual([hashToken(token ?? '')]);
    expect(await oldPasswordWorks()).toBe(false);
  });

  it('status and revoke ask nothing', async () => {
    expect(await run('status', STALE)).toMatchObject({ hasToken: true });
    expect(await run('revoke', STALE)).toMatchObject({ hasToken: false });
  });

  it('a caller who is no admin gets permission-denied, not the question', async () => {
    await expect(run('mint', STALE, 'member1')).rejects.toMatchObject({ code: 'permission-denied' });
  });
});
