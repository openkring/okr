import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SecurityActivityCollection, UserCollection } from '@okr/shared-models';
import { FakeFirestore } from './testing/firestore-fake';
import type { RaiseEventInput } from './events';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()), getFirestore: () => dbRef.current,
}));
const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: log }));
const auth = vi.hoisted(() => ({ getUsers: vi.fn() }));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => auth }));
vi.mock('../srv/push', () => ({ pushToPersons: vi.fn() }));
const raiseMock = vi.hoisted(() => ({ raise: vi.fn() }));
vi.mock('./raise-and-notify', () => ({ raiseAndNotify: raiseMock.raise }));

import { checkOperatorAccounts } from './operator-accounts';
import type { SweepContext } from './sweep-step';

const run = (at = '2026-12-18T10:00:00.000Z') => checkOperatorAccounts({ now: new Date(at), deadline: Date.now() + 10_000 } as SweepContext);
const raised = (): RaiseEventInput[] => raiseMock.raise.mock.calls.map((c) => c[0] as RaiseEventInput);
let db: FakeFirestore;
let accounts: { uid: string; disabled: boolean }[];

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  for (const f of Object.values(log)) f.mockReset();
  raiseMock.raise.mockReset().mockResolvedValue(undefined);
  accounts = [{ uid: 'op1', disabled: false }, { uid: 'op2', disabled: false }];
  auth.getUsers.mockReset().mockImplementation(async (asked: { uid: string }[]) => ({ users: accounts.filter((a) => asked.some((q) => q.uid === a.uid)) }));
  db.seed(`${UserCollection}/op1`, { tenants: ['bka'], personKey: 'p1', roles: { admin: true } });
  db.seed(`${UserCollection}/op2`, { tenants: ['bka'], personKey: 'p2', roles: { admin: true } });
  db.seed(`${UserCollection}/member`, { tenants: ['bka'], personKey: 'p3', roles: { registered: true } });
});

describe('checkOperatorAccounts', () => {
  it('is silent while every operator can sign in', async () => {
    await run();
    expect(raised()).toEqual([]);
    expect(db.ids(SecurityActivityCollection)).toEqual([]);
  });

  it('raises for a disabled and for a deleted operator login, not for a member without one', async () => {
    accounts = [{ uid: 'op1', disabled: true }];
    await run();
    expect(raised()).toMatchObject([
      { type: 'credentialChanged', subject: 'operatorAccountOff:op1', rules: ['operatorAccountOff'], score: 90, fields: { uid: 'op1', personKey: 'p1', details: { reason: 'disabled' } } },
      { type: 'credentialChanged', subject: 'operatorAccountOff:op2', fields: { details: { reason: 'deleted' } } },
    ]);
  });

  it('repeats it once a day, not in every run', async () => {
    accounts[0].disabled = true;
    await run();
    await run('2026-12-18T10:10:00.000Z');
    expect(raised()).toHaveLength(1);
    await run('2026-12-19T10:10:00.000Z');
    expect(raised()).toHaveLength(2);
  });

  it('tries again in the next run when the raise failed, and logs no uid', async () => {
    accounts[0].disabled = true;
    raiseMock.raise.mockRejectedValueOnce(new Error('down op1'));
    await expect(run()).rejects.toThrow();
    await run('2026-12-18T10:10:00.000Z');
    expect(raised()).toHaveLength(2);
    expect(JSON.stringify(log.error.mock.calls)).not.toContain('op1');
  });

  it('fails the step when there is no operator, or Firebase Auth does not answer', async () => {
    auth.getUsers.mockRejectedValue(Object.assign(new Error('x'), { code: 'auth/internal-error' }));
    await expect(run()).rejects.toMatchObject({ code: 'auth/internal-error' });
    db = new FakeFirestore();
    dbRef.current = db;
    await expect(run()).rejects.toMatchObject({ code: 'no-operator' });
  });
});
