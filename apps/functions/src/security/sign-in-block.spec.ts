// Refusing the sign-in of an admin from a country that is not allowed (spec 1.228, Plan F); real events and known networks.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppConfigCollection, KnownNetworksCollection, SecurityActivityCollection, SecurityEventCollection, UserCollection } from '@okr/shared-models';
import type { SecurityEventModel } from '@okr/shared-models';
import { FakeFirestore } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));
const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: log }));
const geoMock = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('./geo', () => ({ EMPTY_GEO: { country: '', asn: 0, asnOrg: '' }, geoLookup: (ip: string) => geoMock.lookup(ip) }));
const pushMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock('./operator-push', () => ({ notifyOperators: (e: SecurityEventModel) => pushMock.notify(e) }));

import { beforeSignIn } from './before-sign-in';
import { allowCountryOnce } from './known-networks';
import { decideSignInBlock, isSignInBlocked, recordBlocked } from './sign-in-block';

const NOW = new Date('2026-12-19T10:15:00.000Z');
const BR = { country: 'BR', asn: 28573, asnOrg: 'Claro' };
const CONFIG = `${AppConfigCollection}/scs`;
const USER = `${UserCollection}/u1`;
const admin = { tenants: ['scs'], roles: { admin: true }, personKey: 'p1', loginEmail: 'anna@example.ch' };
const signIn = { uid: 'u1', ip: '203.0.113.5', userAgent: 'UA', method: 'loginId' };
const hang = (): Promise<never> => new Promise<never>(() => undefined);

let db: FakeFirestore;
let reads: string[];
const events = (): SecurityEventModel[] =>
  db.ids(SecurityEventCollection).map((id) => db.dump(`${SecurityEventCollection}/${id}`) as unknown as SecurityEventModel);
const activities = () => db.ids(SecurityActivityCollection).map((id) => db.dump(`${SecurityActivityCollection}/${id}`));

/** Firestore whose documents of one collection answer with `answer` instead. */
function broken(name: string, answer: () => Promise<never>): void {
  dbRef.current = new Proxy(db, {
    get: (target, key) => key === 'collection'
      ? (path: string) => (path === name ? { doc: () => ({ get: answer, set: answer, create: answer }) } : target.collection(path))
      : Reflect.get(target, key, target),
  });
}
/** The answer and after how many ms it came. */
async function timed(): Promise<{ blocked: boolean; ms: number }> {
  const start = Date.now();
  const settled = isSignInBlocked(signIn).then((blocked) => ({ blocked, ms: Date.now() - start }));
  await vi.advanceTimersByTimeAsync(10_000);
  return settled;
}
const logged = (): string => JSON.stringify([log.warn.mock.calls, log.error.mock.calls, log.info.mock.calls]);

beforeEach(() => {
  db = new FakeFirestore();
  reads = [];
  dbRef.current = new Proxy(db, {
    get: (target, key) => key === 'collection' ? (path: string) => { reads.push(path); return target.collection(path); } : Reflect.get(target, key, target),
  });
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  for (const mock of [log.warn, log.error, log.info]) mock.mockReset();
  geoMock.lookup.mockReset().mockResolvedValue(BR);
  pushMock.notify.mockReset().mockResolvedValue(true);
  db.seed(USER, admin);
  db.seed(CONFIG, { security: { blockForeignSignIn: true } });
});
afterEach(() => { vi.useRealTimers(); });

describe('isSignInBlocked', () => {
  it('blocks an admin abroad and raises blockedSignIn (60), without the address in the log', async () => {
    expect(await isSignInBlocked(signIn)).toBe(true);
    expect(events()).toEqual([expect.objectContaining({
      type: 'blockedSignIn', score: 60, rules: ['foreign'], tenants: ['scs'], count: 1, status: 'open', uid: 'u1', personKey: 'p1',
      loginName: 'anna@example.ch', ip: '203.0.113.5', ...BR, userAgent: 'UA', details: { method: 'loginId' },
    })]);
    expect(activities()).toEqual([expect.objectContaining({ type: 'blockedSignIn', authMethod: 'loginId', uid: 'u1', at: NOW.toISOString(), ...BR })]);
    expect(events()[0].activityKeys).toEqual(db.ids(SecurityActivityCollection));
    expect(pushMock.notify).toHaveBeenCalledTimes(1);
    expect(logged()).not.toMatch(/203\.0\.113|anna|u1/);
  });

  it('two blocked attempts in an hour are one event with count 2, another country is another event', async () => {
    await isSignInBlocked(signIn);
    await isSignInBlocked(signIn);
    expect(events().map((e) => e.count)).toEqual([2]);
    geoMock.lookup.mockResolvedValue({ country: 'US', asn: 7922, asnOrg: 'Comcast' });
    await isSignInBlocked(signIn);
    expect(events().map((e) => [e.country, e.count]).sort()).toEqual([['BR', 2], ['US', 1]]);
  });

  it('takes the allowed countries of the tenant', async () => {
    db.seed(CONFIG, { security: { blockForeignSignIn: true, allowedCountries: ['BR'] } });
    expect(await isSignInBlocked(signIn)).toBe(false);
    geoMock.lookup.mockResolvedValue({ country: 'CH', asn: 3303, asnOrg: 'Swisscom' });
    expect(await isSignInBlocked(signIn)).toBe(true);
  });

  it('lets the country pass for 24 hours after allowCountryOnce', async () => {
    await allowCountryOnce('u1', 'BR', NOW);
    expect(await isSignInBlocked(signIn)).toBe(false);
    vi.setSystemTime(NOW.getTime() + 24 * 3_600_000);
    expect(await isSignInBlocked(signIn)).toBe(true);
  });

  it.each([['no such setting', {}], ['off', { blockForeignSignIn: false }], ['not exactly true', { blockForeignSignIn: 'true' }]])(
    'a tenant that has not opted in (%s) costs the read of the config only', async (_name, security) => {
      db.seed(CONFIG, { security });
      reads = [];
      expect(await isSignInBlocked({ ...signIn, user: admin })).toBe(false);
      expect(reads).toEqual([AppConfigCollection]);
      expect(geoMock.lookup).not.toHaveBeenCalled();
      expect(log.warn).not.toHaveBeenCalled();
    });

  it('a user who is neither admin nor privileged costs no read when the users doc is known', async () => {
    reads = [];
    expect(await isSignInBlocked({ ...signIn, user: { ...admin, roles: { registered: true, treasurer: true } } })).toBe(false);
    expect(reads).toEqual([]);
  });

  it.each([AppConfigCollection, UserCollection, KnownNetworksCollection])('a failing read of %s lets the sign-in pass, with a warning', async (name) => {
    broken(name, () => Promise.reject(Object.assign(new Error('u1 203.0.113.5'), { code: 'unavailable' })));
    expect(await isSignInBlocked(signIn)).toBe(false);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(logged()).not.toMatch(/203\.0\.113|anna|u1/);
    expect(events()).toEqual([]);
  });

  it.each([AppConfigCollection, UserCollection, KnownNetworksCollection])('a read of %s that hangs lets the sign-in pass after 3 s', async (name) => {
    broken(name, hang);
    expect(await timed()).toEqual({ blocked: false, ms: 3000 });
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it('a missing user and an unknown country let the sign-in pass, with a warning', async () => {
    expect(await isSignInBlocked({ ...signIn, uid: 'nobody' })).toBe(false);
    geoMock.lookup.mockResolvedValue({ country: '', asn: 0, asnOrg: '' });
    expect(await isSignInBlocked(signIn)).toBe(false);
    expect(log.warn).toHaveBeenCalledTimes(2);
    expect(events()).toEqual([]);
  });

  it('a geo lookup that hangs lets the sign-in pass after 3 s', async () => {
    geoMock.lookup.mockImplementation(hang);
    expect(await timed()).toEqual({ blocked: false, ms: 3000 });
  });

  it('recording that fails or hangs does not change the answer, and takes at most 1 s', async () => {
    broken(SecurityActivityCollection, () => Promise.reject(new Error('down')));
    expect(await isSignInBlocked(signIn)).toBe(true);
    expect(events()).toHaveLength(1); // the operator hears of it all the same
    broken(SecurityActivityCollection, hang);
    log.warn.mockReset();
    expect(await timed()).toEqual({ blocked: true, ms: 1000 });
    expect(log.warn).toHaveBeenCalledTimes(1); // nobody would notice the missing event otherwise
    expect(logged()).not.toMatch(/203\.0\.113|anna|u1/);
  });

  it('a record that is done in time logs no warning', async () => {
    await isSignInBlocked(signIn);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('deciding alone records nothing; recordBlocked then raises the event', async () => {
    const block = await decideSignInBlock(signIn);
    expect(block).toBeDefined();
    expect([events(), activities()]).toEqual([[], []]);
    if (block) await recordBlocked(signIn, block);
    expect(events()).toHaveLength(1);
  });

  it('a country written as «ch» does not block at home', async () => {
    db.seed(CONFIG, { security: { blockForeignSignIn: true, allowedCountries: ['ch'] } });
    geoMock.lookup.mockResolvedValue({ country: 'CH', asn: 3303, asnOrg: 'Swisscom' });
    expect(await isSignInBlocked(signIn)).toBe(false);
    geoMock.lookup.mockResolvedValue(BR);
    expect(await isSignInBlocked(signIn)).toBe(true);
  });

  it('deciding and recording together take at most 3 s', async () => {
    geoMock.lookup.mockImplementation(() => new Promise((done) => { setTimeout(() => done(BR), 2500); }));
    broken(SecurityActivityCollection, hang);
    expect(await timed()).toEqual({ blocked: true, ms: 3000 });
  });
});

describe('beforeSignIn with the real decision', () => {
  const run = (): Promise<unknown> =>
    (beforeSignIn as unknown as { run: (e: unknown) => Promise<unknown> }).run({ data: { uid: 'u1' }, ipAddress: signIn.ip, userAgent: 'UA' });

  it('refuses and raises one event', async () => {
    await expect(run()).rejects.toMatchObject({ code: 'permission-denied', message: 'sign-in-blocked' });
    expect(events()).toEqual([expect.objectContaining({ type: 'blockedSignIn', uid: 'u1', country: 'BR' })]);
    expect(activities()).toEqual([expect.objectContaining({ type: 'blockedSignIn', authMethod: 'password' })]);
  });

  it('raises nothing for the password check of our own server', async () => {
    geoMock.lookup.mockResolvedValue({ country: 'US', asn: 396982, asnOrg: 'GOOGLE-CLOUD-PLATFORM' });
    await expect(run()).resolves.toBeUndefined();
    expect([...events(), ...activities()]).toEqual([]);
  });

  it('lets the sign-in pass when Firestore fails', async () => {
    broken(AppConfigCollection, () => Promise.reject(new Error('x')));
    await expect(run()).resolves.toBeUndefined();
  });
});

describe('who asks', () => {
  // Read as text, like admin-callables.spec.ts. A new way to get a custom token fails here until it asks or is listed.
  const EXEMPT: Record<string, string> = {
    'auth/step-up.ts': 'the person is signed in already',
    'auth/index.ts': 'impersonation: the session of an admin',
    '_shared/step-up.ts': 'signInToken itself, its callers ask',
  };

  it('every function that makes a custom token asks, except a step-up and impersonation', () => {
    const src = join(__dirname, '..');
    const makers = (readdirSync(src, { recursive: true }) as string[])
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts') && !f.includes('node_modules'))
      .map((file) => ({ file, text: readFileSync(join(src, file), 'utf8') }))
      .filter(({ text }) => /\.createCustomToken\(|\bsignInToken\(/.test(text));
    const asking = makers.filter(({ text }) => /(await|return) isSignInBlocked\(|\bdecideSignInBlock\(/.test(text));
    expect(asking.map(({ file }) => file).sort()).toEqual([
      'auth/login-with-login-id.ts', 'auth/passkey.ts', 'auth/tenant-handoff.ts', 'file-sync/login-code.ts',
    ]);
    expect(makers.filter((m) => !asking.includes(m)).map(({ file }) => file).sort()).toEqual(Object.keys(EXEMPT).sort());
  });
});
