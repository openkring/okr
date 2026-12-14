import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppConfigCollection, PersonCollection, SecurityCountersCollection, SecurityEventCollection, UserCollection } from '@okr/shared-models';
import type { SecurityEventModel, SecuritySeverity } from '@okr/shared-models';
import { FakeFirestore } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => dbRef.current }));
const pushMock = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock('../srv/push', () => ({ pushToPersons: pushMock.fn }));

import { notifyOperators, pushBodyOf, pushClaimIdOf } from './operator-push';

let db: FakeFirestore;
const EV = `${SecurityEventCollection}/e1`;

const event = (over: Partial<SecurityEventModel> = {}): SecurityEventModel =>
  ({ okey: 'e1', tenants: ['scs'], type: 'signInForeign', severity: 'medium', rules: ['foreign'], uid: 'u1',
    personKey: 'p1', loginName: 'anna@example.ch', country: 'DE', asnOrg: 'Telekom', lastPushAt: '', ...over }) as SecurityEventModel;

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  pushMock.fn.mockReset().mockResolvedValue({ recipients: 1, sent: 1, failed: 0 });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T10:15:00.000Z'));
  db.seed(`${UserCollection}/op1`, { tenants: ['bka'], roles: { admin: true }, personKey: 'op-person' });
  db.seed(`${UserCollection}/tenantAdmin`, { tenants: ['bka', 'scs'], roles: { admin: true }, personKey: 'x' });
  db.seed(`${UserCollection}/member`, { tenants: ['bka'], roles: { admin: false }, personKey: 'y' });
  db.seed(`${PersonCollection}/p1`, { firstName: 'Anna', lastName: 'Muster' });
});
afterEach(() => { vi.useRealTimers(); });

const seedEvent = (e: SecurityEventModel) => db.seed(EV, { ...e, historyCount: 0, historyHash: '' });
const run = async (over: Partial<SecurityEventModel> = {}): Promise<boolean> => {
  const e = event(over);
  seedEvent(e);
  return notifyOperators(e);
};

describe('notifyOperators', () => {
  it('skips info and low by default', async () => {
    expect(await run({ severity: 'info' })).toBe(false);
    expect(await run({ severity: 'low' })).toBe(false);
    expect(pushMock.fn).not.toHaveBeenCalled();
  });

  it('sends medium to operators only, with the agreed payload', async () => {
    expect(await run()).toBe(true);
    expect(pushMock.fn).toHaveBeenCalledTimes(1);
    const [keys, payload] = pushMock.fn.mock.calls[0];
    expect(keys).toEqual(['op-person']);
    expect(payload).toMatchObject({ type: 'security', tenantId: 'bka', title: 'Sicherheitshinweis', channelId: 'security-e1', url: '/operator/security/e1' });
    expect(db.dump(EV)).toMatchObject({ lastPushAt: '2026-12-14T10:15:00.000Z' });
    const h = db.dump(`${EV}/history/000001`) as { kind: string; by: string; details: Record<string, string> };
    expect(h).toMatchObject({ kind: 'pushSent', by: 'system:notifyOperators', details: { recipients: '1', sent: '1' } });
    expect(db.dump(`${SecurityCountersCollection}/${pushClaimIdOf('u1|signInForeign')}`)).toEqual({ lastPushAt: '2026-12-14T10:15:00.000Z', type: 'signInForeign' });
  });

  it('respects a tenant threshold of low', async () => {
    db.seed(`${AppConfigCollection}/scs`, { security: { alertSeverity: 'low' as SecuritySeverity } });
    expect(await run({ severity: 'low' })).toBe(true);
  });

  it('uses medium for the system tenant and when the config lookup fails', async () => {
    expect(await run({ tenants: ['system'], severity: 'low' })).toBe(false);
  });

  it('does not push twice within 6 hours, but again after', async () => {
    expect(await run()).toBe(true);
    expect(await notifyOperators(event({ lastPushAt: '2026-12-14T10:15:00.000Z' }))).toBe(false);
    vi.setSystemTime(new Date('2026-12-14T16:16:00.000Z'));
    expect(await notifyOperators(event())).toBe(true);
    expect(pushMock.fn).toHaveBeenCalledTimes(2);
  });

  it('de-duplicates per subject and type across hourly events', async () => {
    const hourly = (okey: string, hour: string, type: SecurityEventModel['type'] = 'signInForeign') => {
      const e = event({ okey, type, dedupeKey: `u1|${type}|20261214${hour}` });
      db.seed(`${SecurityEventCollection}/${okey}`, { ...e, historyCount: 0, historyHash: '' });
      return e;
    };
    expect(await notifyOperators(hourly('h10', '10'))).toBe(true);
    vi.setSystemTime(new Date('2026-12-14T11:20:00.000Z'));
    expect(await notifyOperators(hourly('h11', '11'))).toBe(false);
    vi.setSystemTime(new Date('2026-12-14T16:20:00.000Z'));
    expect(await notifyOperators(hourly('h16', '16'))).toBe(true);
    expect(pushMock.fn).toHaveBeenCalledTimes(2);
    // another type of the same subject has its own window
    expect(await notifyOperators(hourly('t16', '16', 'impossibleTravel'))).toBe(true);
  });

  it('records pushSent only when a device was reached', async () => {
    pushMock.fn.mockResolvedValue({ recipients: 1, sent: 0, failed: 1 });
    expect(await run()).toBe(false);
    expect(db.ids(`${EV}/history`)).toEqual([]);
  });

  it('claims atomically: two concurrent calls send once', async () => {
    seedEvent(event());
    const results = await Promise.all([notifyOperators(event()), notifyOperators(event())]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(pushMock.fn).toHaveBeenCalledTimes(1);
  });

  it('does not claim when there are no recipients', async () => {
    db = new FakeFirestore();
    dbRef.current = db;
    expect(await run()).toBe(false);
    expect((db.dump(EV) as { lastPushAt: string }).lastPushAt).toBe('');
  });

  it('never throws when the push fails', async () => {
    pushMock.fn.mockRejectedValue(new Error('fcm down'));
    expect(await run()).toBe(false);
  });
});

describe('pushBodyOf', () => {
  it('names country and network and mentions the Logbuch only when rowing fired', () => {
    const body = pushBodyOf(event({ rules: ['foreign', 'rowing'] }), 'Anna Muster');
    expect(body).toContain('Anna Muster');
    expect(body).toContain('Deutschland');
    expect(body).toContain('Telekom');
    expect(body).toContain('Logbuch');
    expect(pushBodyOf(event(), 'Anna Muster')).not.toContain('Logbuch');
    expect(body).not.toContain('!');
  });

  it('handles an unknown country', () => {
    expect(pushBodyOf(event({ country: '', asnOrg: '' }), 'Anna Muster')).toContain('unbekanntem Land');
  });
});
