import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import { fakeDb, type Store } from '../credit/testing/credit-fake-db';
import {
  callableKeysAmong, callAccountsOf, callablePersons, checkRingRateLimit, isCallableAccount, tenantCallAccounts, VIDEO_RING_RATE_WINDOW_MS,
} from './video-call.facts';

describe('isCallableAccount', () => {
  it('refuses a kiosk-only account, caller or invitee', () => {
    expect(isCallableAccount({ uid: 'u1', roles: { kiosk: true } })).toBe(false);
    expect(isCallableAccount({ uid: 'u1', roles: { kiosk: true, registered: false } })).toBe(false);
  });

  it('accepts every other account, a kiosk with another role included', () => {
    expect(isCallableAccount({ uid: 'u1', roles: { registered: true } })).toBe(true);
    expect(isCallableAccount({ uid: 'u1', roles: { kiosk: true, admin: true } })).toBe(true);
    expect(isCallableAccount({ uid: 'u1' })).toBe(true);
  });
});

describe('checkRingRateLimit', () => {
  afterEach(() => vi.useRealTimers());

  it('allows 30 rings per hour and per uid, the 31st only after the hour', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-29T10:00:00.000Z'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (let i = 0; i < 30; i++) checkRingRateLimit('rate-uid');
    vi.setSystemTime(new Date('2026-11-29T10:59:00.000Z'));
    expect(() => checkRingRateLimit('rate-uid')).toThrow(/Too many requests/);
    checkRingRateLimit('other-uid');
    vi.setSystemTime(new Date(Date.parse('2026-11-29T10:00:00.000Z') + VIDEO_RING_RATE_WINDOW_MS));
    expect(() => checkRingRateLimit('rate-uid')).not.toThrow();
    warn.mockRestore();
  });
});

/** A fake db that counts the queries per collection, so the specs can pin "one query, not one per member". */
function countingDb(store: Store): { db: Firestore; queries: Record<string, number> } {
  const inner = fakeDb(store) as unknown as { collection(name: string): Record<string, unknown> };
  const queries: Record<string, number> = {};
  const db = {
    ...inner,
    collection: (name: string) => {
      const col = inner.collection(name);
      return {
        ...col,
        where: (...args: unknown[]) => {
          queries[name] = (queries[name] ?? 0) + 1;
          return (col['where'] as (...a: unknown[]) => unknown)(...args);
        },
      };
    },
  } as unknown as Firestore;
  return { db, queries };
}

function accountsStore(): Store {
  return {
    'users/u1': { personKey: 'AnnaKey', tenants: ['scs'], roles: { registered: true } },
    'users/u2': { personKey: 'BeatKey', tenants: ['scs'], roles: { kiosk: true } },          // kiosk-only
    'users/u3': { personKey: 'CarlaKey', tenants: ['scs'], isArchived: true, roles: {} },    // archived
    'users/u4': { personKey: 'CarlaKey', tenants: ['scs'], roles: { registered: true } },    // her second, live account
    'users/u5': { personKey: 'DoraKey', tenants: ['other'], roles: { registered: true } },  // another tenant
    'persons/AnnaKey': { firstName: 'Anna', lastName: 'A' },
    'persons/CarlaKey': { firstName: 'Carla', lastName: 'C' },
  };
}

describe('tenantCallAccounts', () => {
  it('maps lowercased personKeys to real keys and callability from ONE users query', async () => {
    const { db, queries } = countingDb(accountsStore());
    const accounts = await tenantCallAccounts(db, 'scs');
    expect(queries).toEqual({ users: 1 });
    expect([...accounts]).toEqual([
      ['annakey', { key: 'AnnaKey', callable: true }],
      ['beatkey', { key: 'BeatKey', callable: false }],
      ['carlakey', { key: 'CarlaKey', callable: true }],
    ]);
  });
});

describe('callableKeysAmong', () => {
  it('keeps callable persons by their exact key, in input order, without repeats or the caller', async () => {
    const accounts = await tenantCallAccounts(fakeDb(accountsStore()), 'scs');
    expect(callableKeysAmong(['CarlaKey', 'BeatKey', 'AnnaKey', 'CarlaKey', 'annakey', 'DoraKey'], accounts, 'AnnaKey'))
      .toEqual(['CarlaKey']);
  });
});

describe('callablePersons', () => {
  it('reads the accounts in one query per 30 keys, never one per person', async () => {
    const { db, queries } = countingDb(accountsStore());
    const keys = ['AnnaKey', 'BeatKey', 'CarlaKey', 'DoraKey', ...Array.from({ length: 30 }, (_, i) => `Nobody${i}`)];
    expect(await callablePersons(db, keys, 'scs', 'AnnaKey')).toEqual([{ key: 'CarlaKey', name: 'Carla C' }]);
    expect(queries).toEqual({ users: 2 });
  });

  it('reads nothing for an empty list', async () => {
    const { db, queries } = countingDb(accountsStore());
    expect(await callablePersons(db, ['AnnaKey'], 'scs', 'AnnaKey')).toEqual([]);
    expect(queries).toEqual({});
  });

  it('callAccountsOf: an account only in another tenant is not callable here', async () => {
    const accounts = await callAccountsOf(fakeDb(accountsStore()), ['BeatKey', 'CarlaKey', 'DoraKey'], 'scs');
    expect([...accounts.values()]).toEqual([
      { key: 'BeatKey', callable: false }, { key: 'CarlaKey', callable: true }, { key: 'DoraKey', callable: false },
    ]);
  });
});
