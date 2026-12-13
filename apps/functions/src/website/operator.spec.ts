import { describe, expect, it } from 'vitest';
import type { CallableRequest } from 'firebase-functions/v2/https';
import type { Firestore } from 'firebase-admin/firestore';

import { assertOperator } from './operator';

function dbWith(users: Record<string, Record<string, unknown>>): Firestore {
  return {
    collection: () => ({ doc: (id: string) => ({ get: async () => ({ data: () => users[id] }) }) }),
  } as unknown as Firestore;
}

const req = (uid?: string, app = true) => ({ auth: uid ? { uid } : undefined, app: app ? {} : undefined }) as unknown as CallableRequest;

const USERS = {
  op: { tenants: ['bka'], roles: { admin: true }, personKey: 'p1' },
  bkaMember: { tenants: ['bka'], roles: { contentAdmin: true } },
  scsAdmin: { tenants: ['scs'], roles: { admin: true } },
};

describe('assertOperator', () => {
  it('accepts the operator and returns uid and personKey', async () => {
    expect(await assertOperator(dbWith(USERS), req('op'), 'cf')).toEqual({ uid: 'op', personKey: 'p1' });
  });

  it('rejects a bka non-admin', async () => {
    await expect(assertOperator(dbWith(USERS), req('bkaMember'), 'cf')).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it("rejects another tenant's admin", async () => {
    await expect(assertOperator(dbWith(USERS), req('scsAdmin'), 'cf')).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('rejects a missing App Check token and an anonymous caller', async () => {
    await expect(assertOperator(dbWith(USERS), req('op', false), 'cf')).rejects.toMatchObject({ code: 'failed-precondition' });
    await expect(assertOperator(dbWith(USERS), req(undefined), 'cf')).rejects.toMatchObject({ code: 'unauthenticated' });
  });
});
