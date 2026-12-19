import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from '../security/testing/firestore-fake';

const state = vi.hoisted(() => ({ db: undefined as unknown, recorded: [] as Record<string, unknown>[] }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => state.db,
}));
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../security/admin-action', () => ({ recordAdminAction: async (a: Record<string, unknown>) => { state.recorded.push(a); } }));

import { getUserIndex } from '@okr/user-util';
import { resetStepUpCache } from '../_shared/step-up';
import { hash16 } from '../security/counters';
import { handleSetUserRoles } from './user-roles';

const NOW = new Date('2026-12-19T10:00:00.000Z');
const FRESH = { auth_time: NOW.getTime() / 1000 - 10, firebase: { sign_in_provider: 'password' } };
const STALE = { auth_time: NOW.getTime() / 1000 - 3600, firebase: { sign_in_provider: 'password' } };

let db: FakeFirestore;
const call = (data: unknown, uid = 'admin1', token: object = FRESH) =>
  handleSetUserRoles({ auth: { uid, token }, app: { appId: 'a' }, data, rawRequest: { headers: {}, ip: '203.0.113.5' } } as never);
const userDoc = (uid: string) => db.dump(`users/${uid}`) as Record<string, unknown>;
const markers = () => db.ids('security-counters').filter((id) => id.startsWith('roleWriter_')).map((id) => db.dump(`security-counters/${id}`));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  resetStepUpCache();
  state.recorded = [];
  db = new FakeFirestore();
  state.db = db;
  db.seed('security-counters/stepUp', { enforce: true });
  db.seed('users/admin1', { tenants: ['scs'], roles: { registered: true, admin: true } });
  db.seed('users/op', { tenants: ['bka'], roles: { registered: true, admin: true } });
  db.seed('users/u2', {
    tenants: ['scs'], roles: { registered: true }, firstName: 'Anna', lastName: 'Muster', loginEmail: 'a@example.ch', loginId: 'anna', personKey: 'p2', index: 'old',
  });
});

describe('setUserRoles: who may', () => {
  it('refuses a caller who is no admin and records it', async () => {
    db.seed('users/u3', { tenants: ['scs'], roles: { registered: true, privileged: true } });
    await expect(call({ uid: 'u2', roles: { registered: true } }, 'u3')).rejects.toMatchObject({ code: 'permission-denied' });
    expect(state.recorded).toEqual([expect.objectContaining({ action: 'setUserRoles', byUid: 'u3', targetUid: 'u2', denied: true })]);
  });

  it('refuses an admin whose role is only a claim, as the rules do, and records it', async () => {
    db.seed('users/u3', { tenants: ['scs'], roles: { registered: true } });
    await expect(call({ uid: 'u2', roles: { admin: true } }, 'u3', { ...FRESH, admin: true })).rejects.toMatchObject({ code: 'permission-denied' });
    expect(state.recorded).toEqual([expect.objectContaining({ action: 'setUserRoles', byUid: 'u3', targetUid: 'u2', denied: true })]);
    expect(userDoc('u2')['roles']).toEqual({ registered: true });
  });

  it('refuses an impersonation session and records it', async () => {
    await expect(call({ uid: 'u2', roles: { registered: true, memberAdmin: true } }, 'admin1', { ...FRESH, impersonatedBy: 'op' }))
      .rejects.toMatchObject({ code: 'permission-denied' });
    expect(state.recorded).toHaveLength(1);
    expect(userDoc('u2')['roles']).toEqual({ registered: true });
  });

  it.each([
    ['of another tenant', { tenants: ['kwa'], roles: {} }],
    ['shared with another tenant', { tenants: ['scs', 'kwa'], roles: {} }],
    ['without a tenant', { tenants: [], roles: {} }],
    ['of the system', { tenants: ['system'], roles: {} }],
  ])('refuses a user %s', async (_label, doc) => {
    db.seed('users/x', doc);
    await expect(call({ uid: 'x', roles: { memberAdmin: true } })).rejects.toMatchObject({ code: 'not-found' });
    expect(userDoc('x')).toEqual(doc);
  });

  it("never passes the 'uhu' marker, even for a caller who carries it", async () => {
    db.seed('users/admin1', { tenants: ['scs', 'uhu'], roles: { admin: true } });
    db.seed('users/x', { tenants: ['scs', 'uhu'], roles: {} });
    await expect(call({ uid: 'x', roles: { memberAdmin: true } })).rejects.toMatchObject({ code: 'not-found' });
  });

  it('answers not-found for an unknown user', async () => {
    await expect(call({ uid: 'nobody', roles: {} })).rejects.toMatchObject({ code: 'not-found' });
  });

  it('refuses a write while the project is locked, with a message that does not open the dialog; the operator passes', async () => {
    db.seed('security/lock', { readOnly: true });
    db.seed('users/x', { tenants: ['bka'], roles: { registered: true } });
    const refused = await call({ uid: 'u2', roles: { registered: true, admin: true } }, 'admin1', STALE).catch((e: unknown) => e);
    expect(refused).toMatchObject({ code: 'failed-precondition' });
    expect((refused as Error).message).not.toBe('reauth-required');
    expect(userDoc('u2')['roles']).toEqual({ registered: true });
    await expect(call({ uid: 'x', roles: { registered: true, memberAdmin: true } }, 'op')).resolves.toEqual({ ok: true });
  });
});

describe('setUserRoles: the request', () => {
  it.each([
    ['no uid', { roles: {} }],
    ['a uid with a slash', { uid: 'u2/x', roles: {} }],
    ['no roles', { uid: 'u2' }],
    ['roles as a list', { uid: 'u2', roles: ['admin'] }],
    ['an unknown role name', { uid: 'u2', roles: { registered: true, superuser: true } }],
    ['a role that is no boolean', { uid: 'u2', roles: { admin: 'true' } }],
  ])('refuses %s', async (_label, data) => {
    await expect(call(data)).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(userDoc('u2')['roles']).toEqual({ registered: true });
  });

  it('keeps a retired role the user already holds', async () => {
    db.seed('users/u2', { tenants: ['scs'], roles: { registered: true, oldRole: true } });
    await call({ uid: 'u2', roles: { registered: true, oldRole: true, memberAdmin: true } });
    expect(userDoc('u2')['roles']).toEqual({ registered: true, oldRole: true, memberAdmin: true });
  });

  it('ignores uhuModerator: the stored value stays', async () => {
    await call({ uid: 'u2', roles: { registered: true, memberAdmin: true, uhuModerator: true } });
    expect(userDoc('u2')['roles']).toEqual({ registered: true, memberAdmin: true });
    db.seed('users/u2', { tenants: ['scs'], roles: { registered: true, uhuModerator: true } });
    await call({ uid: 'u2', roles: { registered: true, memberAdmin: true } });
    expect(userDoc('u2')['roles']).toEqual({ registered: true, memberAdmin: true, uhuModerator: true });
  });
});

describe('setUserRoles: the step-up', () => {
  it.each(['admin', 'privileged', 'treasurer', 'auditor'])('a stale sign-in may not grant %s, a fresh one may', async (role) => {
    const roles = { registered: true, [role]: true };
    await expect(call({ uid: 'u2', roles }, 'admin1', STALE)).rejects.toMatchObject({ code: 'failed-precondition', message: 'reauth-required' });
    expect(userDoc('u2')).toMatchObject({ roles: { registered: true }, index: 'old' });
    expect(markers()).toEqual([]);
    await expect(call({ uid: 'u2', roles })).resolves.toEqual({ ok: true });
    expect(userDoc('u2')['roles']).toEqual(roles);
  });

  it('a stale sign-in may take admin away, and grant a role that is not sensitive', async () => {
    db.seed('users/u2', { tenants: ['scs'], roles: { registered: true, admin: true, treasurer: true } });
    await call({ uid: 'u2', roles: { registered: true, treasurer: true, memberAdmin: true } }, 'admin1', STALE);
    expect(userDoc('u2')['roles']).toEqual({ registered: true, treasurer: true, memberAdmin: true });
  });

  it('a stored false is not the role: setting it true needs a fresh sign-in', async () => {
    db.seed('users/u2', { tenants: ['scs'], roles: { registered: true, admin: false } });
    await expect(call({ uid: 'u2', roles: { registered: true, admin: true } }, 'admin1', STALE)).rejects.toMatchObject({ message: 'reauth-required' });
  });

  it('judges against the roles stored at the commit, not the ones read first', async () => {
    db.seed('users/u2', { tenants: ['scs'], roles: { registered: true, admin: true } });
    db.holdCommits(2);
    // both read admin: true; the removal wins or loses, but a stale sign-in never brings admin back
    const results = await Promise.allSettled([
      call({ uid: 'u2', roles: { registered: true } }, 'admin1', STALE),
      call({ uid: 'u2', roles: { registered: true, admin: true, memberAdmin: true } }, 'admin1', STALE),
    ]);
    expect(results[0].status).toBe('fulfilled');
    expect(results[1]).toMatchObject({ status: 'rejected', reason: { message: 'reauth-required' } });
    expect(userDoc('u2')['roles']).toEqual({ registered: true });
  });
});

describe('setUserRoles: what it writes', () => {
  it('rebuilds the index and leaves the other fields alone', async () => {
    await call({ uid: 'u2', roles: { registered: true, memberAdmin: true } });
    const doc = userDoc('u2');
    expect(doc['index']).toBe(getUserIndex({ ...doc, okey: 'u2' } as never));
    expect(doc).toMatchObject({ firstName: 'Anna', loginEmail: 'a@example.ch', tenants: ['scs'] });
  });

  it('leaves the admin behind for the trigger, for 24 hours, in the commit of the roles and without the uid of the target', async () => {
    await call({ uid: 'u2', roles: { registered: true, memberAdmin: true } });
    const [marker] = markers();
    expect(markers()).toHaveLength(1);
    expect(marker).toEqual({
      target: hash16('u2'), by: 'admin1', rolesHash: expect.stringMatching(/^[0-9a-f]{16}$/), expireAt: expect.anything(),
    });
    expect((marker?.['expireAt'] as { toMillis(): number }).toMillis()).toBe(NOW.getTime() + 24 * 3_600_000);
    const [note] = (await db.collection('security-counters').where('target', '==', hash16('u2')).get()).docs;
    expect(note.id).toMatch(/^roleWriter_/);
    expect(note.updateTime).toEqual((await db.doc('users/u2').get()).updateTime);
  });

  it('writes nothing when the roles stay the same', async () => {
    await expect(call({ uid: 'u2', roles: { registered: true, admin: false } }, 'admin1', STALE)).resolves.toEqual({ ok: true });
    expect(userDoc('u2')['index']).toBe('old');
    expect(markers()).toEqual([]);
  });

  it('records no admin action of its own: the trigger judges the change', async () => {
    await call({ uid: 'u2', roles: { registered: true, admin: true } });
    expect(state.recorded).toEqual([]);
  });
});
