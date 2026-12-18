import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SecurityCountersCollection, SecurityEventCollection, UserCollection } from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import { FakeFirestore } from './testing/firestore-fake';
import type { RaiseEventInput } from './events';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => {
  const fake = await import('./testing/firestore-fake');
  return {
    ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
    getFirestore: () => dbRef.current,
    FieldValue: fake.FakeFieldValue,
    FieldPath: fake.FakeFieldPath,
  };
});

const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: log }));

const raiseMock = vi.hoisted(() => ({ raise: vi.fn() }));
vi.mock('./raise-and-notify', () => ({
  raiseAndNotify: (input: RaiseEventInput, opts?: unknown) => raiseMock.raise(input, opts),
}));

// test-setup.ts mocks this module for every spec; this one tests the real recorder.
vi.unmock('./denials');

import { denialCounterId, recordDenial } from './denials';
import type { Denial } from './denials';
import { hash16 } from './counters';

const NOW = new Date('2026-12-18T10:15:00.000Z');
const HOUR = '2026121810';
let db: FakeFirestore;

const denial = (over: Partial<Denial> = {}): Denial => ({
  label: 'authAdmin:setPassword', code: 'permission-denied', uid: 'u1', ip: '203.0.113.5', impersonated: false, tenantId: 'scs', ...over,
});
const counter = (by: 'uid' | 'ip', subject: string) => db.dump(`${SecurityCountersCollection}/${denialCounterId(by, subject, HOUR)}`);
const raised = (): RaiseEventInput[] => raiseMock.raise.mock.calls.map((c) => c[0] as RaiseEventInput);

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  raiseMock.raise.mockReset().mockResolvedValue(undefined);
  log.warn.mockReset();
  db.seed(`${UserCollection}/u1`, { tenants: ['kring'], personKey: 'p1', loginEmail: 'anna@example.ch' });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('denialCounterId', () => {
  it('is callDenied_<by>_<hash16>_<hour> and carries no raw subject', () => {
    expect(denialCounterId('uid', 'u1', HOUR)).toBe(`callDenied_uid_${hash16('u1')}_${HOUR}`);
    expect(denialCounterId('ip', '203.0.113.5', HOUR)).not.toContain('203.0.113.5');
  });
});

describe('recordDenial: the counter', () => {
  it('counts a signed-in denial on the uid doc under n.<code>.<label>', async () => {
    await recordDenial(denial(), NOW);
    await recordDenial(denial(), NOW);
    const doc = counter('uid', 'u1');
    expect(doc).toMatchObject({ kind: 'callDenied', denyBy: 'uid', uid: 'u1', hour: HOUR, updatedAt: NOW.toISOString() });
    expect((doc?.['n'] as Record<string, Record<string, number>>)['permission-denied']['authAdmin:setPassword']).toBe(2);
    expect(doc?.['by']).toBeUndefined();
    expect(doc?.['ip']).toBeUndefined();
    expect(doc?.['imp']).toBeUndefined();
    expect((doc?.['expireAt'] as { toMillis(): number }).toMillis()).toBe(NOW.getTime() + 7 * 24 * 3_600_000);
    expect(counter('ip', '203.0.113.5')).toBeUndefined();
  });

  it('counts an anonymous denial on the IP doc', async () => {
    await recordDenial(denial({ uid: '', code: 'unauthenticated', label: 'getMatrixCredentials' }), NOW);
    const doc = counter('ip', '203.0.113.5');
    expect(doc).toMatchObject({ kind: 'callDenied', denyBy: 'ip', ip: '203.0.113.5', hour: HOUR });
    expect(doc?.['by']).toBeUndefined(); // Plan B's attempt counters read `by`
    expect((doc?.['n'] as Record<string, Record<string, number>>)['unauthenticated']['getMatrixCredentials']).toBe(1);
    expect(doc?.['uid']).toBeUndefined();
  });

  it('counts two IPv6 addresses of one /64 on one doc', async () => {
    await recordDenial(denial({ uid: '', code: 'unauthenticated', ip: '2001:db8:1:2::a' }), NOW);
    await recordDenial(denial({ uid: '', code: 'unauthenticated', ip: '2001:db8:1:2:ffff::1' }), NOW);
    const ids = db.ids(SecurityCountersCollection);
    expect(ids).toEqual([denialCounterId('ip', '2001:db8:1:2::', HOUR)]);
    expect((counter('ip', '2001:db8:1:2::')?.['n'] as Record<string, Record<string, number>>)['unauthenticated']['authAdmin:setPassword']).toBe(2);
  });

  it('keeps an impersonated denial as imp: true', async () => {
    await recordDenial(denial({ impersonated: true, label: 'listFoo' }), NOW);
    expect(counter('uid', 'u1')?.['imp']).toBe(true);
  });

  it('writes the label as one field name, even with dots in it', async () => {
    await recordDenial(denial({ code: 'not-found', label: 'a.b' }), NOW);
    const n = counter('uid', 'u1')?.['n'] as Record<string, Record<string, number>>;
    expect(n['not-found']['a.b']).toBe(1);
  });

  it('puts no raw uid or IP into a doc id', async () => {
    await recordDenial(denial({ uid: 'secretUid' }), NOW);
    await recordDenial(denial({ uid: '', ip: '198.51.100.77' }), NOW);
    for (const id of db.ids(SecurityCountersCollection)) {
      expect(id).not.toContain('secretUid');
      expect(id).not.toContain('198.51.100.77');
    }
  });

  it('counts nothing for an anonymous caller without an IP', async () => {
    await recordDenial(denial({ uid: '', ip: '' }), NOW);
    await recordDenial(denial({ uid: '', ip: 'unknown' }), NOW);
    expect(db.ids(SecurityCountersCollection)).toEqual([]);
  });
});

describe('recordDenial: failure', () => {
  it('resolves when Firestore throws', async () => {
    dbRef.current = { collection: () => { throw new Error('boom'); } };
    await expect(recordDenial(denial(), NOW)).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalled();
  });

  it('resolves after the budget when Firestore hangs', async () => {
    vi.useFakeTimers();
    const hanging = { set: () => new Promise(() => undefined), get: () => new Promise(() => undefined) };
    dbRef.current = {
      collection: () => ({ doc: () => hanging, where: () => ({ where: () => ({ orderBy: () => ({ limit: () => hanging }) }) }) }),
    };
    let done = false;
    const p = recordDenial(denial(), NOW).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(1_999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(done).toBe(true);
  });
});

describe('recordDenial: D1 (deniedAdminCall)', () => {
  it('raises one callDenied for a signed-in permission-denied on an admin callable, and pushes', async () => {
    await recordDenial(denial(), NOW);
    expect(raised()).toHaveLength(1);
    expect(raised()[0]).toMatchObject({
      type: 'callDenied', tenants: ['scs'], subject: 'u1', rules: ['deniedAdminCall'], score: 70,
      fields: { uid: 'u1', details: { functions: 'authAdmin:setPassword', codes: 'permission-denied' } },
    });
    expect(raiseMock.raise.mock.calls[0][1]).toBeUndefined(); // default: push
  });

  it('raises nothing for not-found on the same label', async () => {
    await recordDenial(denial({ code: 'not-found' }), NOW);
    expect(raised()).toEqual([]);
    expect(counter('uid', 'u1')).toBeDefined();
  });

  it('raises nothing for a callable that is not an admin one, or without a uid', async () => {
    await recordDenial(denial({ label: 'listMyLoginTenants' }), NOW);
    await recordDenial(denial({ uid: '' }), NOW);
    expect(raised()).toEqual([]);
  });

  it('adds deniedAfterSuspicious and deniedImpersonated', async () => {
    db.seed(`${SecurityEventCollection}/e1`, {
      uid: 'u1', type: 'signInForeign', severity: 'medium', status: 'open', createdAt: zurichStoreDateTime(new Date(NOW.getTime() - 3_600_000)),
    });
    await recordDenial(denial({ impersonated: true }), NOW);
    expect(raised()[0]).toMatchObject({ rules: ['deniedAdminCall', 'deniedAfterSuspicious', 'deniedImpersonated'], score: 120 });
  });

  it('takes the tenants from users/{uid} when the denial has none', async () => {
    await recordDenial(denial({ tenantId: '' }), NOW);
    expect(raised()[0].tenants).toEqual(['kring']);
  });

  it('names the person and the login name from the same read of users/{uid}', async () => {
    const get = vi.spyOn(db, 'collection');
    await recordDenial(denial({ tenantId: '' }), NOW);
    expect(raised()[0].fields).toMatchObject({ personKey: 'p1', loginName: 'anna@example.ch' });
    expect(get.mock.calls.filter(([name]) => name === UserCollection)).toHaveLength(1);
    get.mockRestore();
  });

  it('raises without a person when users/{uid} is missing', async () => {
    await recordDenial(denial({ uid: 'u2', tenantId: '' }), NOW);
    expect(raised()[0]).toMatchObject({ tenants: [], fields: { uid: 'u2', personKey: '', loginName: '' } });
  });

  it('still counts when raising fails', async () => {
    raiseMock.raise.mockRejectedValue(new Error('down'));
    await expect(recordDenial(denial(), NOW)).resolves.toBeUndefined();
    expect(counter('uid', 'u1')).toBeDefined();
  });
});
