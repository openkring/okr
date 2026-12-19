import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SecurityActivityCollection, SecurityCountersCollection } from '@okr/shared-models';
import type { SecurityActivityModel } from '@okr/shared-models';
import { FakeDocRef, FakeFieldValue, FakeFirestore } from './testing/firestore-fake';
import type { RaiseEventInput } from './events';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
  FieldValue: (await import('./testing/firestore-fake')).FakeFieldValue,
}));
const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: log }));
const raiseMock = vi.hoisted(() => ({ raise: vi.fn() }));
vi.mock('./raise-and-notify', () => ({ raiseAndNotify: raiseMock.raise }));

import { resetCanaries } from './canaries';
import { hash16 } from './counters';
import { resetRuntimeAccount } from './runtime-account';
import { bucketBefore, bucketOf, countsOf, judgedCount, MAX_COMPARED_FIELDS, recordWrite, stepOf, turnedEncrypted } from './wipe-check';
import type { WriteChange } from './wipe-check';

const AT = new Date('2026-12-18T10:15:00.000Z');
const OWN = 'runtime@proj-test.iam.gserviceaccount.com';
const LEAKED = 'leaked@proj-test.iam.gserviceaccount.com';
const DOC = { tenants: ['scs'], isArchived: false, notes: 'Ein ganz normaler Text über das Rudern' };
const cipher = (): string => randomBytes(96).toString('base64');
let db: FakeFirestore;

const change = (o: Partial<WriteChange> = {}): WriteChange =>
  ({ collection: 'persons', docId: 'd1', before: DOC, after: undefined, authType: 'app_user', authId: 'u1', at: AT, ...o });
const many = (n: number, o: Partial<WriteChange> = {}): Promise<unknown> =>
  Promise.all(Array.from({ length: n }, (_, i) => recordWrite(change({ docId: `d${i}`, ...o }))));
const update = { after: { ...DOC, notes: 'Ein anderer Text' } };
const raised = (): RaiseEventInput[] => raiseMock.raise.mock.calls.map((c) => c[0] as RaiseEventInput);
const locks = (): unknown[] => raiseMock.raise.mock.calls.map((c) => (c[1] as { autoLock?: boolean }).autoLock);
const activities = (): SecurityActivityModel[] =>
  db.ids(SecurityActivityCollection).map((id) => db.dump(`${SecurityActivityCollection}/${id}`) as unknown as SecurityActivityModel);
/** Runs `work` over the whole 30 s of its attempts on a fake clock. */
const onFakeClock = async (work: () => Promise<unknown>): Promise<void> => {
  vi.useFakeTimers();
  const done = work();
  await vi.advanceTimersByTimeAsync(30_000);
  await done;
  vi.useRealTimers();
};
const openWindow = (): void => db.seed(`${SecurityCountersCollection}/deployWindow`,
  { kind: 'maintenance', from: '2026-12-18T10:00:00.000Z', until: '2026-12-18T10:30:00.000Z' });

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  vi.stubEnv('SECURITY_RUNTIME_SA', OWN);
  vi.stubEnv('SECURITY_CANARIES', '{"docs":["decoy1"],"objects":[]}');
  resetCanaries();
  resetRuntimeAccount();
  raiseMock.raise.mockReset().mockResolvedValue(undefined);
  for (const f of Object.values(log)) f.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('pure helpers', () => {
  const counts = (deletes: number, overwrites: number, encrypted = 0) => ({ deletes, overwrites, encrypted });

  it.each([
    ['a create', undefined, DOC, counts(0, 0)],
    ['a delete', DOC, undefined, counts(1, 0)],
    ['an update', DOC, { ...DOC, notes: 'x' }, counts(0, 1)],
    ['an archive', DOC, { ...DOC, isArchived: true }, counts(1, 0)],
    ['an update of an archived doc', { ...DOC, isArchived: true }, { ...DOC, isArchived: true, notes: 'x' }, counts(0, 1)],
    ['a restore', { ...DOC, isArchived: true }, DOC, counts(0, 1)],
    ['a lost tenant', { ...DOC, tenants: ['scs', 'kring'] }, { ...DOC, tenants: ['kring'] }, counts(1, 0)],
    ['a replaced tenant', DOC, { ...DOC, tenants: ['kring'] }, counts(1, 0)],
    ['an added tenant', DOC, { ...DOC, tenants: ['scs', 'kring'] }, counts(0, 1)],
    ['the tenants field removed', DOC, { isArchived: false }, counts(1, 0)],
  ])('countsOf: %s', (_n, before, after, expected) => {
    expect(countsOf(before, after)).toEqual(expected);
  });

  it('countsOf: an archive that encrypts the content is both', () => {
    expect(countsOf(DOC, { ...DOC, isArchived: true, notes: cipher() })).toEqual(counts(1, 0, 1));
  });

  it('turnedEncrypted looks at the top level and one level down, not deeper', () => {
    const text = DOC.notes;
    expect(turnedEncrypted({ a: text }, { a: cipher() })).toBe(true);
    expect(turnedEncrypted({ m: { a: text } }, { m: { a: cipher() } })).toBe(true);
    expect(turnedEncrypted({ l: ['x', text] }, { l: ['x', cipher()] })).toBe(true);
    expect(turnedEncrypted({ m: { n: { a: text } } }, { m: { n: { a: cipher() } } })).toBe(false);
    expect(turnedEncrypted({ a: text, n: null, t: 3 }, { a: `${text} und mehr`, n: null, t: 4 })).toBe(false);
    expect(turnedEncrypted({}, { a: cipher() })).toBe(false);
  });

  const URL = 'https://example.ch/verein/2026/anlass?id=aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3z';
  it.each([
    ['a removed field and a new encrypted one', { a: DOC.notes }, { blob: cipher() }, true],
    ['a text field retyped, its content in a new field', { a: DOC.notes }, { a: 0, blob: cipher() }, true],
    ['a text field replaced by a map with the encrypted text', { a: DOC.notes }, { a: { v: cipher() } }, true],
    ['a map replaced by one encrypted string', { m: { a: DOC.notes } }, { m: cipher() }, true],
    ['a number turned into an encrypted string, the text removed', { a: DOC.notes, n: 3 }, { n: cipher() }, true],
    ['a cleared text and a formerly empty field', { a: DOC.notes, b: '' }, { a: '', b: cipher() }, true],
    ['a renamed field', { a: DOC.notes }, { b: DOC.notes }, false],
    ['a removed field and a new id', { a: DOC.notes }, { key: 'aB3dE5fG7hJ9kL1mN3pQ' }, false],
    ['a removed field and a new url', { a: DOC.notes }, { url: URL }, false],
    ['a new encrypted-looking field only', { a: DOC.notes }, { a: DOC.notes, blob: cipher() }, false],
    ['a removed token and a new one', { a: cipher() }, { b: cipher() }, false],
  ])('turnedEncrypted: %s', (_n, before, after, expected) => {
    expect(turnedEncrypted(before, after)).toBe(expected);
  });

  it('turnedEncrypted judges the start of a very long field, and takes a write with too many changes for encrypted', () => {
    expect(turnedEncrypted({ a: DOC.notes.repeat(5000) }, { a: randomBytes(300_000).toString('base64') })).toBe(true);
    const fields = (v: string): Record<string, string> => Object.fromEntries(Array.from({ length: MAX_COMPARED_FIELDS }, (_, i) => [`f${i}`, v]));
    expect(turnedEncrypted({ ...fields('a'), z: DOC.notes }, { ...fields('b'), z: cipher() })).toBe(true);
    expect(turnedEncrypted(fields('a'), fields('b'))).toBe(true);
    expect(turnedEncrypted({ ...fields('a'), f0: 'b' }, fields('b'))).toBe(false); // one change below the cap
    expect(turnedEncrypted({ a: DOC.notes }, fields('b'))).toBe(true); // replaced by as many new fields
    expect(turnedEncrypted(fields('a'), {})).toBe(false); // nothing new: nothing can be encrypted
    expect(turnedEncrypted({ ...fields('a'), z: DOC.notes }, { ...fields('a'), z: cipher() })).toBe(true);
  });

  it('bucketBefore crosses the hour, the day and the year', () => {
    expect(['20261218102', '20261218100', '20261218000', '20270101000'].map(bucketBefore))
      .toEqual(['20261218101', '20261218095', '20261217235', '20261231235']);
  });

  it.each([
    ['below half the threshold, whatever came before', [49, 24], undefined],
    ['half the threshold, the sum below it', [24, 25], undefined],
    ['half the threshold, the sum reaches it', [25, 25], 50],
    ['two counts just below it', [49, 49], 98],
    ['the bucket before raised by itself', [50, 49], undefined],
    ['the bucket before raised with the one before it', [49, 49, 49], undefined],
    ['the one after that raises again', [49, 49, 49, 49], 98],
    ['its own count is enough', [50, 50], 50],
  ])('judgedCount: %s', (_n, deletes, expected) => {
    const slots = ['20261218100', '20261218101', '20261218102', '20261218103'];
    const buckets = Object.fromEntries(deletes.map((n, i) => [slots[i], { deletes: n }]));
    expect(judgedCount(buckets, slots[deletes.length - 1], 'deletes', 50)).toBe(expected);
  });

  it('bucketOf and stepOf', () => {
    expect(bucketOf(AT)).toBe('20261218101');
    expect(bucketOf(new Date('2026-12-18T10:20:00.000Z'))).toBe('20261218102');
    expect([0, 49, 50, 99, 100, 199, 200].map((n) => stepOf(n, 50))).toEqual([-1, -1, 0, 0, 1, 1, 2]);
  });
});

describe('recordWrite: W1 massWipe', () => {
  it('49 deletes raise nothing, the 50th raises once with the count, the next raise comes at 100', async () => {
    for (let i = 0; i < 49; i++) await recordWrite(change());
    expect(raised()).toHaveLength(0);
    await recordWrite(change());
    expect(raised()).toHaveLength(1);
    expect(raised()[0]).toMatchObject({
      type: 'ransomware', subject: 'massWipe:u1', rules: ['massWipe'], score: 90, count: 50, at: AT,
      fields: { uid: 'u1', details: { signal: 'massWipe', collection: 'persons', writer: 'u1', authType: 'app_user' } },
    });
    expect(raised()[0].fields.details).not.toHaveProperty('count');
    expect(activities()[0].details).toMatchObject({ count: '50' });
    expect(locks()).toEqual([true]);
    for (let i = 0; i < 49; i++) await recordWrite(change());
    expect(raised()).toHaveLength(1);
    await recordWrite(change());
    expect(raised().map((r) => r.count)).toEqual([50, 100]);
    expect(activities()).toHaveLength(2);
    expect(activities().map((a) => a.type)).toEqual(['ransomware', 'ransomware']);
  });

  it('parallel runs lose no count and raise once per step', async () => {
    await many(80);
    expect(db.dump(`${SecurityCountersCollection}/wipe_${hash16('u1')}_20261218`)).toMatchObject({ buckets: { 20261218101: { deletes: 80 } } });
    expect(raised()).toHaveLength(1);
  });

  it('counts archives, detached tenants and deletes of all collections together', async () => {
    await many(20, { collection: 'bills' });
    await many(20, { after: { ...DOC, isArchived: true } });
    await many(9, { after: { ...DOC, tenants: [] } });
    expect(raised()).toHaveLength(0);
    await many(1, { collection: 'trips' });
    expect(raised()).toMatchObject([{ count: 50, fields: { details: { collection: 'trips' } } }]);
  });

  const at = (time: string): Partial<WriteChange> => ({ at: new Date(`2026-12-18T${time}:00.000Z`) });

  it('counts per writer and per bucket of the write time', async () => {
    await many(49);
    await many(49, { authId: 'u2' });
    await many(49, at('10:30')); // not the bucket after
    await many(24, at('10:40')); // below half the threshold
    expect(raised()).toHaveLength(0);
  });

  it('a wipe split between two buckets (49 and 49) raises W1 once, with the lock', async () => {
    await many(49, { after: { ...DOC, isArchived: true } });
    for (let i = 0; i < 49; i++) await recordWrite(change({ ...at('10:20'), after: { ...DOC, isArchived: true } }));
    expect(raised()).toMatchObject([{ subject: 'massWipe:u1', count: 74 }]);
    expect(locks()).toEqual([true]);
    await recordWrite(change(at('10:20'))); // its own 50th: the same finding
    expect(raised()).toHaveLength(1);
  });

  it('what the bucket before raised is not raised again by a small rest', async () => {
    await many(60);
    await many(30, at('10:20'));
    expect(raised()).toHaveLength(1);
  });

  it('sees the bucket before across midnight, and raises when the day before cannot be read', async () => {
    await many(49, { at: new Date('2026-12-17T23:55:00.000Z') });
    await many(25, at('00:05'));
    expect(raised()).toMatchObject([{ count: 74 }]);
    const get = FakeDocRef.prototype.get;
    vi.spyOn(FakeDocRef.prototype, 'get').mockImplementation(function (this: FakeDocRef) {
      return this.id.endsWith('_20261217') ? Promise.reject(new Error('down')) : get.call(this);
    });
    await many(50, { ...at('00:05'), authId: 'u2' });
    expect(raised()).toHaveLength(2);
  });

  it('a writer below half the threshold costs one read per write', async () => {
    const get = vi.spyOn(FakeDocRef.prototype, 'get');
    await many(24, at('00:05'));
    expect(get).toHaveBeenCalledTimes(24);
  });

  it('24 archives every 10 minutes: the 300th of the day raises W1 without the lock, the next one comes at 600', async () => {
    const archive = { after: { ...DOC, isArchived: true } };
    const slow = async (from: number, to: number): Promise<void> => {
      for (let i = from; i < to; i++) {
        await recordWrite(change({ ...archive, at: new Date(Date.parse('2026-12-18T01:00:00.000Z') + Math.floor(i / 24) * 600_000) }));
      }
    };
    await slow(0, 299);
    expect(raised()).toHaveLength(0);
    await slow(299, 599);
    expect(raised()).toMatchObject([{ subject: 'massWipe:u1', rules: ['massWipe'], count: 300, fields: { details: { period: 'day' } } }]);
    await slow(599, 600);
    expect(raised().map((r) => r.count)).toEqual([300, 600]);
    expect(locks()).toEqual([false, false]);
  });

  it('a create counts nothing and touches no doc', async () => {
    await many(120, { before: undefined, after: DOC });
    await recordWrite(change({ before: undefined }));
    expect(db.ids(SecurityCountersCollection)).toEqual([]);
  });

  it('keeps no uid, email or content in a counter or a log line, and no content in the finding', async () => {
    await many(50, { authType: 'service_account', authId: LEAKED });
    const stored = db.ids(SecurityCountersCollection).map((id) => `${id} ${JSON.stringify(db.dump(`${SecurityCountersCollection}/${id}`))}`).join();
    expect(stored).not.toContain(LEAKED);
    expect(JSON.stringify([raised(), activities()])).not.toContain('Rudern');
    expect(raised()[0]).toMatchObject({ subject: `massWipe:${LEAKED}`, fields: { loginName: LEAKED } });
    expect(raised()[0].fields.uid).toBeUndefined();
    expect(JSON.stringify([log.warn.mock.calls, log.error.mock.calls])).not.toContain(LEAKED);
  });
});

describe('recordWrite: W2 massOverwrite and W3 encryptedContent', () => {
  it('99 updates raise nothing, the 100th raises W2', async () => {
    await many(99, update);
    expect(raised()).toHaveLength(0);
    await many(1, update);
    expect(raised()).toMatchObject([{ rules: ['massOverwrite'], score: 70, count: 100 }]);
  });

  it('4 docs turned encrypted raise nothing, the 5th raises W3', async () => {
    const encrypted = () => ({ after: { ...DOC, notes: cipher() } });
    await many(4, encrypted());
    expect(raised()).toHaveLength(0);
    await many(1, encrypted());
    expect(raised()).toMatchObject([{ rules: ['encryptedContent'], score: 90, count: 5 }]);
  });
});

describe('recordWrite: our own functions and the automatic lock', () => {
  it('does not count our own service account, whatever its case', async () => {
    await many(120, { authType: 'service_account', authId: OWN.toUpperCase() });
    expect(db.ids(SecurityCountersCollection)).toEqual([]);
    expect(raised()).toHaveLength(0);
  });

  it('a user whose uid is the address of our account is counted', async () => {
    await many(50, { authId: OWN });
    expect(raised()).toHaveLength(1);
  });

  it('own account unknown: counts a service account without the lock, a member with it', async () => {
    vi.stubEnv('SECURITY_RUNTIME_SA', '');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('no metadata server')));
    await many(50, { authType: 'service_account', authId: LEAKED });
    await many(50);
    expect(raised()).toHaveLength(2);
    expect(locks()).toEqual([false, true]);
  });

  it.each([
    ['another service account', 'service_account', LEAKED, true],
    ['a console user', 'user', 'someone@example.ch', true],
    ['a service account without an email', 'service_account', '1234567890', false],
    ['a writer without an id', 'system', undefined, false],
    ['an end user written as api_key', 'api_key', 'uid1', true],
    ["an uid written as 'user', which Google does not document", 'user', 'uid1', false],
  ])('%s: counted, lock %s', async (_n, authType, authId, autoLock) => {
    await many(50, { authType, authId });
    expect(raised()).toHaveLength(1);
    expect(locks()).toEqual([autoLock]);
  });

  it("an 'unknown' writer is counted as a user, but may be one of our jobs: no lock", async () => {
    await many(50, { authType: 'unknown' });
    expect(raised()).toMatchObject([{ subject: 'massWipe:u1', fields: { uid: 'u1' } }]);
    expect(locks()).toEqual([false]);
  });

  it('inside a window, and while it cannot be read, it raises without the lock', async () => {
    openWindow();
    await many(50);
    expect(raised()[0].fields.details).toMatchObject({ window: 'maintenance' });
    db.seed(`${SecurityCountersCollection}/deployWindow`, { kind: 'x' });
    await many(50, { authId: 'u2' });
    expect(raised()[1].fields.details).toMatchObject({ window: 'unknown' });
    expect(locks()).toEqual([false, false]);
  });

  it('asks for the window of the write, not of its processing', async () => {
    openWindow();
    await many(50, { at: new Date('2026-12-18T10:31:00.000Z') });
    expect(locks()).toEqual([true]);
  });
});

describe('recordWrite: W9 canary', () => {
  it.each([
    ['a delete', {}], ['an update', update], ['a create', { before: undefined, after: DOC }],
  ])('%s of a decoy doc raises at once and does not name the decoy', async (_n, o) => {
    await recordWrite(change({ docId: 'decoy1', ...o }));
    expect(raised()).toMatchObject([{ subject: 'canary:u1', rules: ['canary'], score: 100 }]);
    expect(locks()).toEqual([true]);
    expect(JSON.stringify([raised(), activities()])).not.toContain('decoy1');
  });

  it('raises for our own account (without the lock) and inside a window', async () => {
    await recordWrite(change({ docId: 'decoy1', authType: 'service_account', authId: OWN }));
    openWindow();
    await recordWrite(change({ docId: 'decoy1' }));
    expect(raised().map((r) => r.subject)).toEqual([`canary:${OWN}`, 'canary:u1']);
    expect(locks()).toEqual([false, false]);
  });

  it('raises although the counter fails', async () => {
    vi.spyOn(FakeDocRef.prototype, 'set').mockRejectedValue(new Error('down'));
    await recordWrite(change({ docId: 'decoy1' }));
    expect(raised()).toHaveLength(1);
  });
});

describe('recordWrite: failures', () => {
  it('a failing counter write never throws and logs only a code', async () => {
    vi.spyOn(FakeDocRef.prototype, 'set').mockRejectedValue(new Error('secret text u1'));
    await expect(recordWrite(change())).resolves.toBeUndefined();
    expect(log.error.mock.calls).toEqual([['wipeCheck: failed (Error)']]);
  });

  it('a raise that fails for good marks the activity and lets the next write raise, which clears the mark', async () => {
    await many(49);
    raiseMock.raise.mockRejectedValue(new Error('down'));
    await onFakeClock(() => recordWrite(change()));
    expect(activities()[0].details).toMatchObject({ raiseFailed: 'true' });
    raiseMock.raise.mockReset().mockResolvedValue(undefined);
    await recordWrite(change());
    expect(raised()).toMatchObject([{ count: 51 }]);
    expect(activities()).toHaveLength(1);
    expect(activities()[0].details['raiseFailed']).toBeUndefined();
  });

  it.each([['app_user', 'true'], ['unknown', 'false']])(
    'a parallel burst of an %s whose raise fails for good, and no later write: mark, lock decision, no claim left', async (authType, autoLock) => {
      raiseMock.raise.mockRejectedValue(new Error('down'));
      await onFakeClock(() => many(60, { authType }));
      expect(activities()).toHaveLength(1);
      expect(activities()[0].details).toMatchObject({ raiseFailed: 'true', autoLock });
      expect(db.ids(SecurityCountersCollection)).toEqual([expect.stringMatching(/^wipe_/)]);
    });

  it('a claim that was stored although its create reported an existing doc is its own', async () => {
    await many(49);
    const create = FakeDocRef.prototype.create;
    vi.spyOn(FakeDocRef.prototype, 'create').mockImplementation(async function (this: FakeDocRef, data) {
      await create.call(this, data);
      if (this.id.startsWith('wipeClaim_')) await create.call(this, data); // the SDK sends it again after a lost answer
    });
    await recordWrite(change());
    expect(raised()).toHaveLength(1);
  });

  it('a claim that cannot be read is somebody else\'s', async () => {
    await many(50);
    const get = FakeDocRef.prototype.get;
    vi.spyOn(FakeDocRef.prototype, 'get').mockImplementation(function (this: FakeDocRef) {
      return this.id.startsWith('wipeClaim_') ? Promise.reject(new Error('secret text u1')) : get.call(this);
    });
    await recordWrite(change());
    expect(raised()).toHaveLength(1);
    expect(log.warn.mock.calls).toEqual([['wipeCheck: reading a claim failed (Error)']]);
  });

  it('raises when the claim or the activity cannot be written', async () => {
    await many(49);
    vi.spyOn(FakeDocRef.prototype, 'create').mockRejectedValue(new Error('down'));
    await recordWrite(change());
    expect(raised()).toHaveLength(1);
  });

  it('uses the increment sentinel, not a read value', async () => {
    const set = vi.spyOn(FakeDocRef.prototype, 'set');
    await recordWrite(change());
    expect((set.mock.calls[0][0] as Record<string, unknown>)['buckets']).toEqual({ 20261218101: { deletes: FakeFieldValue.increment(1) } });
  });
});
