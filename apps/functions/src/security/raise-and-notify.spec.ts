// From the finding to the push and the automatic project lock (real raiseEvent, lock and notifyOperators).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INFRA_RULE_SCORES, RANSOMWARE_RULE_SCORES } from '@okr/security-event-util';
import { SecurityActivityCollection, SecurityEventCollection, UserCollection } from '@okr/shared-models';
import { FakeFirestore } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
  FieldValue: (await import('./testing/firestore-fake')).FakeFieldValue,
}));
vi.mock('firebase-functions/v2', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-functions/v2')>()), logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
const pushMock = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock('../srv/push', () => ({ pushToPersons: pushMock.fn }));
const lockSpy = vi.hoisted(() => ({ fail: 0, calls: 0 }));
vi.mock('./lock', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lock')>();
  return {
    ...actual,
    lockForEvent: async (input: Parameters<typeof actual.lockForEvent>[0]) => {
      lockSpy.calls++;
      if (lockSpy.fail > 0) {
        lockSpy.fail--;
        throw Object.assign(new Error('x'), { code: 14 });
      }
      return actual.lockForEvent(input);
    },
  };
});

import type { RaiseEventInput } from './events';
import { setLock } from './lock';
import { raiseAndNotify } from './raise-and-notify';
import { raiseSurely } from './raise-surely';

const LOCK = 'security/lock';
const LOCK_HISTORY = `${LOCK}/history`;
const SCORES: Record<string, number> = { ...RANSOMWARE_RULE_SCORES, ...INFRA_RULE_SCORES };
let db: FakeFirestore;

const input = (rule: string, over: Partial<RaiseEventInput> = {}): RaiseEventInput => ({
  type: rule in INFRA_RULE_SCORES ? 'infraChange' : 'ransomware', tenants: [], subject: 'w:acct@x', rules: [rule],
  score: SCORES[rule], activityKey: 'a1', fields: {}, ...over,
});
const locked = (): boolean => db.dump(LOCK) !== undefined; // the doc is the lock
const events = (): string[] => db.ids(SecurityEventCollection);
const unlock = () => setLock({ readOnly: false, by: 'op1', reason: 'geprüft', eventKey: '' });

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  lockSpy.fail = 0;
  lockSpy.calls = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-18T12:00:00.000Z'));
  pushMock.fn.mockReset().mockResolvedValue({ recipients: 1, sent: 1, failed: 0 });
  db.seed(`${UserCollection}/op1`, { tenants: ['bka'], roles: { admin: true }, personKey: 'op-person' });
});
afterEach(() => { vi.useRealTimers(); });

describe('raiseAndNotify: automatic lock', () => {
  it.each(['massWipe', 'iamChange', 'canary'])('%s locks the project and pushes', async (rule) => {
    await raiseAndNotify(input(rule), { autoLock: true });
    expect(db.dump(LOCK)).toMatchObject({ readOnly: true, by: `auto:${rule}`, eventKey: events()[0] });
    expect(pushMock.fn).toHaveBeenCalledTimes(1);
  });

  it.each(['massOverwrite', 'encryptedContent', 'recoveryTampering', 'exfiltration', 'rulesRelease', 'functionDeploy', 'secretChange'])(
    '%s never locks', async (rule) => {
      await raiseAndNotify(input(rule, { score: 100 }), { autoLock: true });
      expect(events()).toHaveLength(1);
      expect(lockSpy.calls).toBe(0);
    });

  it.each([[undefined], [{}], [{ autoLock: false }]])('never locks with options %j', async (options) => {
    await raiseAndNotify(input('massWipe'), options);
    expect(lockSpy.calls).toBe(0);
  });

  it('never locks below severity high', async () => {
    await raiseAndNotify(input('massWipe', { severity: 'medium' }), { autoLock: true });
    expect(lockSpy.calls).toBe(0);
  });

  it('judges the rules of this raise, not those the event holds already', async () => {
    await raiseAndNotify(input('massWipe'), { autoLock: false });
    await raiseAndNotify(input('encryptedContent', { activityKey: 'a2' }), { autoLock: true });
    expect(events()).toHaveLength(1);
    expect(db.dump(`${SecurityEventCollection}/${events()[0]}`)?.['rules']).toEqual(['massWipe', 'encryptedContent']);
    expect(locked()).toBe(false);
  });

  it('a failed lock: the event stands, the push went out, the raise failed; the retry locks without a second push', async () => {
    lockSpy.fail = 1;
    await expect(raiseAndNotify(input('massWipe'), { autoLock: true })).rejects.toMatchObject({ code: 14 });
    expect(events()).toHaveLength(1);
    expect(pushMock.fn).toHaveBeenCalledTimes(1);
    expect(locked()).toBe(false);
    await raiseAndNotify(input('massWipe'), { autoLock: true });
    expect(locked()).toBe(true);
    expect(events()).toHaveLength(1);
    expect(pushMock.fn).toHaveBeenCalledTimes(1);
  });

  it('a lock that keeps failing through raiseSurely marks the activity, a later pickup locks', async () => {
    db.seed(`${SecurityActivityCollection}/a1`, { details: { signal: 'massWipe' } });
    const surely = (pending: boolean) => raiseSurely(input('massWipe'), { caller: 't', autoLock: true, deadline: Date.now() + 100, pending });
    lockSpy.fail = 1;
    expect(await surely(false)).toBe(false);
    expect(db.dump(`${SecurityActivityCollection}/a1`)?.['details']).toMatchObject({ raiseFailed: 'true', autoLock: 'true' });
    expect(await surely(true)).toBe(true);
    expect(locked()).toBe(true);
    expect(pushMock.fn).toHaveBeenCalledTimes(1);
  });

  it('a redelivery after the operator lifted the lock does not lock again, the next hour does', async () => {
    await raiseAndNotify(input('massWipe'), { autoLock: true });
    await unlock();
    await raiseAndNotify(input('massWipe'), { autoLock: true });
    await raiseAndNotify(input('massWipe', { activityKey: 'a2' }), { autoLock: true });
    expect(locked()).toBe(false);
    vi.setSystemTime(new Date('2026-12-18T13:00:00.000Z'));
    await raiseAndNotify(input('massWipe', { activityKey: 'a3' }), { autoLock: true });
    expect(locked()).toBe(true);
  });

  it('a redelivery after the event was handled and the lock lifted does not lock again', async () => {
    await raiseAndNotify(input('massWipe'), { autoLock: true });
    await unlock();
    db.tamper(`${SecurityEventCollection}/${events()[0]}`, { status: 'actioned' });
    await raiseAndNotify(input('massWipe'), { autoLock: true });
    expect(events()).toHaveLength(2); // the follow-up event
    expect(locked()).toBe(false);
  });

  it('two parallel raises of the same event: one lock, one history entry', async () => {
    await Promise.all(['a1', 'a2'].map((activityKey) => raiseAndNotify(input('massWipe', { activityKey }), { autoLock: true })));
    expect(locked()).toBe(true);
    expect(events()).toHaveLength(1);
    expect(db.ids(LOCK_HISTORY)).toEqual(['000001']);
    const history = `${SecurityEventCollection}/${events()[0]}/history`;
    expect(db.ids(history).filter((id) => (db.dump(`${history}/${id}`)?.['details'] as { action?: string }).action === 'lock')).toHaveLength(1);
  });

  it('a failed push does not stop the lock', async () => {
    pushMock.fn.mockRejectedValue(new Error('x'));
    await raiseAndNotify(input('massWipe'), { autoLock: true });
    expect(locked()).toBe(true);
  });

  it('locks without a push too', async () => {
    await raiseAndNotify(input('massWipe'), { push: false, autoLock: true });
    expect(locked()).toBe(true);
    expect(pushMock.fn).not.toHaveBeenCalled();
  });
});
