// Handing over an account (password, login email, Benutzername, impersonation) needs a fresh sign-in (spec 1.228, Plan F).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from '../security/testing/firestore-fake';

const state = vi.hoisted(() => ({
  db: undefined as unknown,
  emails: {} as Record<string, string>,
  effects: [] as string[],
  recorded: [] as Record<string, unknown>[],
}));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => state.db,
}));
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({
    getUser: async (uid: string) => ({ uid, email: state.emails[uid] }),
    getUserByEmail: async () => { throw Object.assign(new Error('none'), { code: 'auth/user-not-found' }); },
    updateUser: async (uid: string, patch: { email?: string }) => {
      state.effects.push(`updateUser:${uid}`);
      if (patch.email) state.emails[uid] = patch.email;
      return { uid, email: state.emails[uid] };
    },
    createCustomToken: async (uid: string) => { state.effects.push(`token:${uid}`); return 't'; },
  }),
}));
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../security/admin-action', () => ({ recordAdminAction: async (a: Record<string, unknown>) => { state.recorded.push(a); } }));

import { resetStepUpCache } from '../_shared/step-up';
import { handleCreateCustomToken, handleSetPassword, handleUpdateFirebaseUser } from './index';
import { handleSetLoginId, handleSwapLoginEmail } from './login-id-admin';

const token = (ageSeconds: number) => ({ auth_time: Date.now() / 1000 - ageSeconds, firebase: { sign_in_provider: 'password' } });
let db: FakeFirestore;

beforeEach(() => {
  resetStepUpCache();
  state.effects = [];
  state.recorded = [];
  state.emails = { holder: 'anna@example.ch', newcomer: 'beat@login.example.ch' };
  db = new FakeFirestore();
  state.db = db;
  db.seed('security-counters/stepUp', { enforce: true });
  db.seed('app-config/scs', { appDomain: 'app.example.ch' });
  db.seed('users/admin1', { tenants: ['scs'], roles: { admin: true } });
  db.seed('users/holder', { tenants: ['scs'], loginEmail: 'anna@example.ch', loginId: 'anna', personKey: 'p1' });
  db.seed('users/newcomer', { tenants: ['scs'], loginEmail: 'beat@login.example.ch', loginId: 'beat', personKey: 'p2' });
});

type Handler = (request: never) => Promise<unknown>;
const run = (handler: Handler, data: object, ageSeconds: number, uid = 'admin1') =>
  handler({ auth: { uid, token: token(ageSeconds) }, app: { appId: 'a' }, data, rawRequest: { headers: {}, ip: '203.0.113.5' } } as never);

const CASES: [string, Handler, object][] = [
  ['createCustomToken', handleCreateCustomToken, { uid: 'holder' }],
  ['setPassword', handleSetPassword, { uid: 'holder', password: 'secret-secret' }],
  ['updateFirebaseUser with another email', handleUpdateFirebaseUser, { uid: 'holder', email: 'new@example.ch' }],
  ['setLoginId', handleSetLoginId, { uid: 'newcomer', loginId: 'beatrice' }],
  ['swapLoginEmail', handleSwapLoginEmail, { holderUid: 'holder', newcomerUid: 'newcomer' }],
];

describe.each(CASES)('%s', (_name, handler, data) => {
  it('is refused with a stale sign-in and changes nothing', async () => {
    const before = ['holder', 'newcomer'].map((uid) => db.dump(`users/${uid}`));
    await expect(run(handler, data, 3600)).rejects.toMatchObject({ code: 'failed-precondition', message: 'reauth-required' });
    expect(state.effects).toEqual([]);
    expect(['holder', 'newcomer'].map((uid) => db.dump(`users/${uid}`))).toEqual(before);
    expect(state.recorded).toEqual([]);
  });

  it('works with a fresh sign-in', async () => {
    await run(handler, data, 10);
    expect(state.effects.length).toBeGreaterThan(0);
  });

  it('a caller who is no admin gets permission-denied, not the question', async () => {
    await expect(run(handler, data, 3600, 'holder')).rejects.toMatchObject({ code: 'permission-denied' });
    expect(state.effects).toEqual([]);
  });
});

it('updateFirebaseUser with the same email asks nothing', async () => {
  await run(handleUpdateFirebaseUser, { uid: 'holder', email: 'Anna@Example.ch', displayName: 'Anna M' }, 3600);
  expect(state.effects).toEqual(['updateUser:holder']);
});

it('setLoginId with the Benutzername the user already has asks nothing', async () => {
  await expect(run(handleSetLoginId, { uid: 'newcomer', loginId: 'beat' }, 3600)).resolves.toEqual({ loginId: 'beat' });
});

it('a user of another tenant stays not-found', async () => {
  db.seed('users/foreign', { tenants: ['kwa'] });
  await expect(run(handleSetPassword, { uid: 'foreign', password: 'secret-secret' }, 3600)).rejects.toMatchObject({ code: 'not-found' });
});
