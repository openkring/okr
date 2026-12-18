import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserCollection } from '@okr/shared-models';
import { FakeFirestore } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()), getFirestore: () => dbRef.current,
}));
const denial = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('./denials', () => ({ recordDenial: denial.record }));
const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-functions/v2')>()), logger: log,
}));

import { setSecurityLock } from './set-security-lock';

const LOCK = 'security/lock';
let db: FakeFirestore;
const call = (data: unknown, uid: string | undefined = 'op1', app: unknown = { appId: 'x' }) =>
  (setSecurityLock as unknown as { run: (r: unknown) => Promise<unknown> }).run({ data, app, auth: uid ? { uid, token: {} } : undefined, rawRequest: { headers: {} } });

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  denial.record.mockReset();
  for (const f of Object.values(log)) f.mockReset();
  db.seed(`${UserCollection}/op1`, { tenants: ['bka'], roles: { admin: true } });
  db.seed(`${UserCollection}/admin1`, { tenants: ['scs'], roles: { admin: true } });
});

describe('setSecurityLock', () => {
  it('locks and unlocks as the operator', async () => {
    expect(await call({ readOnly: true, reason: '  Verdacht ', eventKey: 'e1' })).toEqual({ ok: true, changed: true });
    expect(db.dump(LOCK)).toMatchObject({ readOnly: true, by: 'op1', reason: 'Verdacht', eventKey: 'e1' });
    expect(await call({ readOnly: true, reason: 'nochmals' })).toEqual({ ok: true, changed: false });
    expect(await call({ readOnly: false, reason: 'geprüft' })).toEqual({ ok: true, changed: true });
    expect(db.dump(LOCK)).toBeUndefined();
    expect(db.dump(`${LOCK}/history/000002`)).toMatchObject({ by: 'op1', details: { action: 'unlock' } });
  });

  it.each([['admin1', 'permission-denied'], [undefined, 'unauthenticated']])('refuses %s, counts the refusal and logs no uid', async (uid, code) => {
    db.seed(LOCK, { readOnly: true, since: 'x', by: 'auto:canary', reason: 'r', eventKey: 'e' });
    const request = { data: { readOnly: false, reason: 'x' }, app: { appId: 'x' }, auth: uid ? { uid, token: {} } : undefined, rawRequest: { headers: {} } };
    await expect((setSecurityLock as unknown as { run: (r: unknown) => Promise<unknown> }).run(request)).rejects.toMatchObject({ code });
    expect(db.dump(LOCK)).toMatchObject({ readOnly: true, by: 'auto:canary' });
    expect(denial.record).toHaveBeenCalledTimes(1);
    expect(denial.record.mock.calls[0][0]).toMatchObject({ label: 'setSecurityLock', code });
    expect(JSON.stringify(Object.values(log).flatMap((f) => f.mock.calls))).not.toContain('admin1');
  });

  it.each([
    [undefined], [{ reason: 'x' }], [{ readOnly: 'true', reason: 'x' }], [{ readOnly: true }], [{ readOnly: true, reason: '   ' }],
    [{ readOnly: true, reason: 7 }], [{ readOnly: true, reason: 'x'.repeat(501) }], [{ readOnly: true, reason: 'x', eventKey: 'a/b' }],
    [{ readOnly: true, reason: 'x', eventKey: 7 }],
  ])('refuses the input %j', async (data) => {
    await expect(call(data)).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(db.dump(LOCK)).toBeUndefined();
  });

  it('takes a reason of 500 characters', async () => {
    expect(await call({ readOnly: true, reason: 'x'.repeat(500) })).toEqual({ ok: true, changed: true });
  });
});
