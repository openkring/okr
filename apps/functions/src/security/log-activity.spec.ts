import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppConfigCollection, SecurityActivityCollection, SecurityCountersCollection, UserCollection } from '@okr/shared-models';
import type { SecurityActivityModel } from '@okr/shared-models';
import { FakeFirestore, FakeQuery } from './testing/firestore-fake';
import type { RaiseEventInput } from './events';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));

const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: log }));

vi.mock('./geo', () => ({
  EMPTY_GEO: { country: '', asn: 0, asnOrg: '' },
  clientIpOf: () => '203.0.113.5',
  geoLookup: async () => ({ country: 'CH', asn: 3303, asnOrg: 'Swisscom' }),
}));

const raiseMock = vi.hoisted(() => ({ raise: vi.fn() }));
vi.mock('./raise-and-notify', () => ({ raiseAndNotify: (input: RaiseEventInput) => raiseMock.raise(input) }));

import { hash16 } from './counters';
import { handleLogActivity, LOG_ACTIVITY_CAP_PER_HOUR } from './log-activity';
import type { LogActivityRequest } from './log-activity';

const NOW = new Date('2026-12-14T10:15:00.000Z');
let db: FakeFirestore;

const activities = (): SecurityActivityModel[] =>
  db.ids(SecurityActivityCollection).map((id) => db.dump(`${SecurityActivityCollection}/${id}`) as unknown as SecurityActivityModel);
const raised = (): RaiseEventInput[] => raiseMock.raise.mock.calls.map((c) => c[0] as RaiseEventInput);

const call = (data: Partial<LogActivityRequest> | Record<string, unknown>, token: Record<string, unknown> = {}, uid = 'u1') =>
  handleLogActivity({ auth: { uid, token }, data: { tenantId: 'scs', ...data }, rawRequest: { headers: { 'user-agent': 'UA' }, ip: '203.0.113.5' } });

const seedActivity = (type: string, minutesAgo: number, details: Record<string, string> = {}): void => {
  db.seed(`${SecurityActivityCollection}/${type}${minutesAgo}${Math.random().toString(36).slice(2, 6)}`, {
    type, tenants: ['scs'], uid: 'u1', at: new Date(NOW.getTime() - minutesAgo * 60_000).toISOString(), details,
  });
};

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  raiseMock.raise.mockReset().mockResolvedValue(undefined);
  db.seed(`${AppConfigCollection}/scs`, { security: { allowedCountries: ['CH'] } });
  db.seed(`${UserCollection}/u1`, { tenants: ['scs'], personKey: 'p1', roles: { registered: true } });
});
afterEach(() => { vi.useRealTimers(); });

describe('handleLogActivity', () => {
  it('refuses an unauthenticated call', async () => {
    await expect(handleLogActivity({ data: { type: 'export', tenantId: 'scs' }, rawRequest: { headers: {} } }))
      .rejects.toMatchObject({ code: 'unauthenticated' });
  });

  it('refuses an unknown type and a foreign tenant', async () => {
    await expect(call({ type: 'hack' })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(call({ type: 'export', tenantId: 'other' })).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(activities()).toEqual([]);
  });

  it('records a plain export and raises the base export event', async () => {
    seedActivity('export', 60 * 24 * 10, { kind: 'csv', pii: 'true', rows: '3' });
    await expect(call({ type: 'export', kind: 'csv', feature: 'members', route: '/members', pii: true, rows: 3, appVersion: '1.228.0' }))
      .resolves.toEqual({ ok: true });
    const act = activities().find((a) => a.at === NOW.toISOString());
    expect(act).toMatchObject({
      type: 'export', uid: 'u1', personKey: 'p1', functionName: 'logActivity', appVersion: '1.228.0', userAgent: 'UA', country: 'CH',
      details: { kind: 'csv', feature: 'members', route: '/members', pii: 'true', rows: '3' },
    });
    expect(raised()).toHaveLength(1);
    expect(raised()[0]).toMatchObject({ type: 'export', rules: [], score: 0, count: 3 });
  });

  it('raises exportBurst for an export of 600 pii rows, with count 600', async () => {
    await call({ type: 'export', kind: 'csv', pii: true, rows: 600 });
    expect(raised()).toHaveLength(1);
    expect(raised()[0]).toMatchObject({ type: 'exportBurst', count: 600 });
    expect(raised()[0].rules).toContain('exportBurst');
  });

  it('counts the past pii exports of the hour towards exportBurst', async () => {
    for (let i = 1; i <= 4; i++) seedActivity('export', i * 5, { kind: 'csv', pii: 'true', rows: '1' });
    await call({ type: 'export', kind: 'csv', pii: true, rows: 1 });
    expect(raised()[0]).toMatchObject({ type: 'exportBurst' });
  });

  it('raises a pii print as print, and as exportAfterSuspicious when impersonated', async () => {
    await call({ type: 'print', kind: 'print', pii: true, rows: 0 });
    expect(raised()[0]).toMatchObject({ type: 'print' });
    await call({ type: 'print', kind: 'print', pii: true }, { impersonatedBy: 'admin1' });
    expect(raised()[1]).toMatchObject({ type: 'exportAfterSuspicious' });
  });

  it('raises exportAfterSuspicious for an impersonated pii export, with impersonatedBy in the details', async () => {
    await call({ type: 'export', kind: 'csv', pii: true, rows: 2 }, { impersonatedBy: 'admin1' });
    expect(raised()).toHaveLength(1);
    expect(raised()[0]).toMatchObject({ type: 'exportAfterSuspicious', fields: { details: { impersonatedBy: 'admin1' } } });
    expect(raised()[0].rules).toContain('impersonatedSensitive');
    expect(activities()[0]).toMatchObject({ impersonatedBy: 'admin1' });
  });

  it('stores a rows value of -5 or "x" as 0', async () => {
    await call({ type: 'export', kind: 'csv', pii: false, rows: -5 });
    await call({ type: 'export', kind: 'csv', pii: false, rows: 'x' } as unknown as LogActivityRequest);
    expect(activities().map((a) => a.details['rows'])).toEqual(['0', '0']);
  });

  it('cuts strings to 100 characters', async () => {
    await call({ type: 'export', kind: 'k'.repeat(300), feature: 'f'.repeat(300), route: 'r'.repeat(300) });
    const [act] = activities();
    expect(act.details['kind']).toHaveLength(100);
    expect(act.details['feature']).toHaveLength(100);
    expect(act.details['route']).toHaveLength(100);
  });

  it('raises massDelete only at 20 deletes in the hour', async () => {
    await call({ type: 'delete', collection: 'persons', count: 5 });
    expect(raised()).toEqual([]);
    seedActivity('delete', 10, { collection: 'persons', count: '14' });
    await call({ type: 'delete', collection: 'persons', count: 1 });
    expect(raised()).toHaveLength(1);
    expect(raised()[0]).toMatchObject({ type: 'massDelete', count: 1, rules: ['massDelete'] });
    const act = activities().find((a) => a.details['count'] === '1');
    expect(act?.details).toEqual({ collection: 'persons', count: '1' });
  });

  it('raises vaultProbe on the third vault failure in 15 min only', async () => {
    seedActivity('vaultUnlockFailed', 20);
    seedActivity('vaultUnlockFailed', 5);
    await call({ type: 'vaultUnlockFailed' });
    expect(raised()).toEqual([]);
    await call({ type: 'vaultUnlockFailed' });
    expect(raised()).toHaveLength(1);
    expect(raised()[0]).toMatchObject({ type: 'vaultProbe', rules: ['vaultProbe'] });
  });

  it('records nothing past the hourly cap, except one activityCapped at the crossing', async () => {
    const id = `activity_${hash16('u1')}_2026121410`;
    db.seed(`${SecurityCountersCollection}/${id}`, { count: LOG_ACTIVITY_CAP_PER_HOUR });
    for (let i = 0; i < 3; i++) await expect(call({ type: 'delete', collection: 'persons', count: 1 })).resolves.toEqual({ ok: true });
    expect(activities().map((a) => a.type)).toEqual(['activityCapped']);
    expect(raised()).toEqual([]);
    // no more writes after the crossing: the counter stays at CAP + 1
    expect(db.dump(`${SecurityCountersCollection}/${id}`)['count']).toBe(LOG_ACTIVITY_CAP_PER_HOUR + 1);
  });

  it('records call 120 itself normally', async () => {
    const id = `activity_${hash16('u1')}_2026121410`;
    db.seed(`${SecurityCountersCollection}/${id}`, { count: LOG_ACTIVITY_CAP_PER_HOUR - 1 });
    await call({ type: 'delete', collection: 'persons', count: 1 });
    expect(activities().map((a) => a.type)).toEqual(['delete']);
    expect(db.dump(`${SecurityCountersCollection}/${id}`)['count']).toBe(LOG_ACTIVITY_CAP_PER_HOUR);
  });

  it('skips the tenant check for a capped call', async () => {
    db.seed(`${SecurityCountersCollection}/activity_${hash16('u1')}_2026121410`, { count: LOG_ACTIVITY_CAP_PER_HOUR + 1 });
    await expect(call({ type: 'export', tenantId: 'other' })).resolves.toEqual({ ok: true });
    expect(activities()).toEqual([]);
  });

  it('ignores an impersonatedBy that is not a string', async () => {
    await call({ type: 'export', kind: 'csv', pii: false }, { impersonatedBy: { evil: true } });
    expect(activities()[0].impersonatedBy ?? '').toBe('');
  });

  it('counts calls on an hourly counter doc that expires after 7 days', async () => {
    await call({ type: 'vaultUnlockFailed' });
    const counter = db.dump(`${SecurityCountersCollection}/activity_${hash16('u1')}_2026121410`);
    expect(counter['count']).toBe(1);
    expect((counter['expireAt'] as { toMillis(): number }).toMillis()).toBe(NOW.getTime() + 7 * 24 * 3_600_000);
  });

  it('fails closed when the call counter fails: answers ok, loads no context and records nothing', async () => {
    db.runTransaction = () => Promise.reject(new Error('contention'));
    const queries = vi.spyOn(FakeQuery.prototype, 'get');
    try {
      await expect(call({ type: 'export', kind: 'csv', pii: true, rows: 600 })).resolves.toEqual({ ok: true });
      expect(queries).not.toHaveBeenCalled();
    } finally {
      queries.mockRestore();
    }
    expect(activities()).toEqual([]);
    expect(raised()).toEqual([]);
  });
});
