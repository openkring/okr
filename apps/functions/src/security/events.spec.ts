import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SecurityEventCollection } from '@okr/shared-models';
import type { SecurityEventHistoryEntry, SecurityEventModel } from '@okr/shared-models';
import { FakeFirestore } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async () => ({
  getFirestore: () => dbRef.current,
  FieldValue: (await import('./testing/firestore-fake')).FakeFieldValue,
}));

import { MAX_ACTIVITY_KEYS, dedupeKeyOf, raiseEvent } from './events';
import type { RaiseEventInput } from './events';
import { verifyHistory } from './history';
import { zurichStoreDateTime } from '@okr/shared-util-core';

let db: FakeFirestore;
beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T10:15:00.000Z'));
});
afterEach(() => { vi.useRealTimers(); });

const input = (over: Partial<RaiseEventInput> = {}): RaiseEventInput => ({
  type: 'signInForeign', tenants: ['scs'], subject: 'u1', rules: ['foreign'], score: 40,
  activityKey: 'a1', fields: { uid: 'u1', country: 'US', ip: '1.2.3.4' }, ...over,
});

const events = (): (SecurityEventModel & { id: string })[] =>
  db.ids(SecurityEventCollection).map((id) => ({ ...(db.dump(`${SecurityEventCollection}/${id}`) as unknown as SecurityEventModel), id }));
const history = (id: string): SecurityEventHistoryEntry[] =>
  db.ids(`${SecurityEventCollection}/${id}/history`).map((h) => db.dump(`${SecurityEventCollection}/${id}/history/${h}`) as unknown as SecurityEventHistoryEntry);

describe('raiseEvent anonymous subject', () => {
  it('keeps the ip out of the dedupeKey and the history details', async () => {
    await raiseEvent(input({ type: 'loginFailedBurst', subject: '203.0.113.7', fields: { ip: '203.0.113.7', loginName: 'x@y.ch' } }));
    const [e] = events();
    expect(e.dedupeKey).toMatch(/^[0-9a-f]{16}\|loginFailedBurst\|2026121410$/);
    expect(JSON.stringify(e.dedupeKey)).not.toContain('203.0.113.7');
    expect(JSON.stringify(history(e.id))).not.toContain('203.0.113.7');
  });
});

describe('dedupeKeyOf', () => {
  it('is subject|type|yyyyMMddHH in UTC', () => {
    expect(dedupeKeyOf('u1', 'export', new Date('2026-12-14T23:59:59.999Z'))).toBe('u1|export|2026121423');
  });
});

describe('raiseEvent', () => {
  it('creates an event with a created history entry', async () => {
    const r = await raiseEvent(input());
    expect(r).toEqual({ eventKey: expect.any(String), created: true, severity: 'low' });
    const [e] = events();
    expect(e.id).toBe(r.eventKey);
    expect(e).not.toHaveProperty('okey');
    expect(e).toMatchObject({
      type: 'signInForeign', tenants: ['scs'], uid: 'u1', country: 'US', ip: '1.2.3.4', count: 1, score: 40,
      severity: 'low', rules: ['foreign'], activityKeys: ['a1'], status: 'open',
      dedupeKey: 'u1|signInForeign|2026121410', historyCount: 1,
    });
    expect(e.createdAt).toMatch(/^\d{14}$/);
    expect(history(e.id).map((h) => h.kind)).toEqual(['created']);
    expect(await verifyHistory(e.id)).toEqual({ ok: true });
  });

  it('aggregates the same subject and type within the hour', async () => {
    const r1 = await raiseEvent(input());
    vi.setSystemTime(new Date('2026-12-14T10:45:00.000Z'));
    const r2 = await raiseEvent(input({ activityKey: 'a2' }));
    expect(r2).toEqual({ eventKey: r1.eventKey, created: false, severity: 'low' });
    const all = events();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ count: 2, activityKeys: ['a1', 'a2'] });
    expect(history(r1.eventKey).map((h) => h.kind)).toEqual(['created', 'countIncreased']);
  });

  it('writes countIncreased at most once per event', async () => {
    const r1 = await raiseEvent(input());
    await raiseEvent(input({ activityKey: 'a2' }));
    await raiseEvent(input({ activityKey: 'a3' }));
    expect(events()[0].count).toBe(3);
    expect(history(r1.eventKey).map((h) => h.kind)).toEqual(['created', 'countIncreased']);
  });

  it('opens a new event in the next hour', async () => {
    const r1 = await raiseEvent(input());
    vi.setSystemTime(new Date('2026-12-14T11:00:00.000Z'));
    const r2 = await raiseEvent(input({ activityKey: 'a2' }));
    expect(r2.created).toBe(true);
    expect(r2.eventKey).not.toBe(r1.eventKey);
    expect(events().map((e) => e.count)).toEqual([1, 1]);
  });

  it('raises severity when a later score is higher', async () => {
    const r1 = await raiseEvent(input({ score: 40 }));
    const r2 = await raiseEvent(input({ score: 95, rules: ['foreign', 'travel'], activityKey: 'a2' }));
    expect(r1.severity).toBe('low');
    expect(r2.severity).toBe('high');
    expect(events()[0]).toMatchObject({ score: 95, severity: 'high', rules: ['foreign', 'travel'] });
    expect(history(r1.eventKey).map((h) => h.kind)).toEqual(['created', 'countIncreased', 'scoreRaised']);
    expect(await verifyHistory(r1.eventKey)).toEqual({ ok: true });
  });

  it('keeps the higher score when a later score is lower', async () => {
    await raiseEvent(input({ score: 70 }));
    const r = await raiseEvent(input({ score: 10, activityKey: 'a2' }));
    expect(r.severity).toBe('medium');
    expect(events()[0]).toMatchObject({ score: 70, severity: 'medium' });
  });

  it('does not aggregate into an event that is no longer open', async () => {
    const r1 = await raiseEvent(input());
    db.tamper(`${SecurityEventCollection}/${r1.eventKey}`, { status: 'acknowledged' });
    const r2 = await raiseEvent(input({ activityKey: 'a2' }));
    expect(r2.created).toBe(true);
    expect(r2.eventKey).not.toBe(r1.eventKey);
    expect(events()).toHaveLength(2);
  });

  it('raiseEvent after handling aggregates further raises into one follow-up event', async () => {
    const r1 = await raiseEvent(input());
    db.tamper(`${SecurityEventCollection}/${r1.eventKey}`, { status: 'acknowledged' });
    db.holdCommits(2);
    const [a, b] = await Promise.all([raiseEvent(input({ activityKey: 'a2' })), raiseEvent(input({ activityKey: 'a3' }))]);
    expect(db.retries).toBeGreaterThanOrEqual(1);
    expect(a.eventKey).toBe(b.eventKey);
    expect(a.eventKey).not.toBe(r1.eventKey);
    const all = events();
    expect(all).toHaveLength(2);
    const followUp = all.find((e) => e.id === a.eventKey);
    expect(followUp).toMatchObject({ count: 2, status: 'open' });
    expect([...(followUp?.activityKeys ?? [])].sort()).toEqual(['a2', 'a3']);
    expect(all.find((e) => e.id === r1.eventKey)).toMatchObject({ followUpKey: a.eventKey, count: 1, status: 'acknowledged' });
    // a third raise still lands in the follow-up
    const c = await raiseEvent(input({ activityKey: 'a4' }));
    expect(c).toMatchObject({ eventKey: a.eventKey, created: false });
  });

  it('opens a second follow-up when the first one was handled too', async () => {
    const r1 = await raiseEvent(input());
    db.tamper(`${SecurityEventCollection}/${r1.eventKey}`, { status: 'acknowledged' });
    const f1 = await raiseEvent(input({ activityKey: 'a2' }));
    db.tamper(`${SecurityEventCollection}/${f1.eventKey}`, { status: 'falsePositive' });
    const f2 = await raiseEvent(input({ activityKey: 'a3' }));
    expect(f2.created).toBe(true);
    expect(new Set([r1.eventKey, f1.eventKey, f2.eventKey]).size).toBe(3);
    expect(db.dump(`${SecurityEventCollection}/${r1.eventKey}`)).toMatchObject({ followUpKey: f2.eventKey });
  });

  it('files an event without a tenant under system', async () => {
    const r = await raiseEvent(input({ tenants: [] }));
    expect(db.dump(`${SecurityEventCollection}/${r.eventKey}`)).toMatchObject({ tenants: ['system'] });
  });

  it('does not fail on undefined values inside details', async () => {
    const r = await raiseEvent(input({ fields: { uid: 'u1', details: { tripKey: 't1', other: undefined as unknown as string } } }));
    expect(db.dump(`${SecurityEventCollection}/${r.eventKey}`)).toMatchObject({ details: { tripKey: 't1' } });
  });

  it('ends two concurrent raises for the same key in one event', async () => {
    db.holdCommits(2);
    const [a, b] = await Promise.all([raiseEvent(input()), raiseEvent(input({ activityKey: 'a2' }))]);
    expect(db.retries).toBeGreaterThanOrEqual(1);
    expect(a.eventKey).toBe(b.eventKey);
    expect([a.created, b.created].sort()).toEqual([false, true]);
    expect(history(a.eventKey).map((h) => h.kind)).toEqual(['created', 'countIncreased']);
    const all = events();
    expect(all).toHaveLength(1);
    expect(all[0].count).toBe(2);
    expect(await verifyHistory(a.eventKey)).toEqual({ ok: true });
  });
});

describe('raiseEvent activityKeys cap', () => {
  it('keeps the newest 200 activityKeys while count keeps counting', async () => {
    const r = await raiseEvent(input({ activityKey: 'a0000' }));
    const seeded = Array.from({ length: MAX_ACTIVITY_KEYS }, (_, i) => `a${String(i).padStart(4, '0')}`);
    db.tamper(`${SecurityEventCollection}/${r.eventKey}`, { activityKeys: seeded, count: MAX_ACTIVITY_KEYS });
    await raiseEvent(input({ activityKey: 'new1' }));
    await raiseEvent(input({ activityKey: 'new2' }));
    const [e] = events();
    expect(e.activityKeys).toHaveLength(MAX_ACTIVITY_KEYS);
    expect(e.activityKeys.slice(-2)).toEqual(['new1', 'new2']);
    expect(e.activityKeys[0]).toBe('a0002');
    expect(e.count).toBe(MAX_ACTIVITY_KEYS + 2);
  });
});

describe('raiseEvent with a counted finding', () => {
  const burst = (over: Partial<RaiseEventInput> = {}): RaiseEventInput =>
    input({ type: 'loginFailedBurst', subject: '203.0.113.7', fields: { ip: '203.0.113.7' }, ...over });

  it('a new event takes the given count', async () => {
    await raiseEvent(burst({ count: 7 }));
    expect(events()[0].count).toBe(7);
  });

  it('an aggregated event keeps the larger of stored and given count', async () => {
    await raiseEvent(burst({ count: 5 }));
    await raiseEvent(burst({ count: 3, activityKey: 'a2' }));
    expect(events()[0].count).toBe(5);
    await raiseEvent(burst({ count: 9, activityKey: 'a3' }));
    expect(events()).toHaveLength(1);
    expect(events()[0].count).toBe(9);
  });

  it('without count it still adds one', async () => {
    await raiseEvent(burst());
    await raiseEvent(burst({ activityKey: 'a2' }));
    expect(events()[0].count).toBe(2);
  });

  it('a handled event is followed by a new event with the given count', async () => {
    const r1 = await raiseEvent(burst({ count: 5 }));
    db.tamper(`${SecurityEventCollection}/${r1.eventKey}`, { status: 'acknowledged' });
    const r2 = await raiseEvent(burst({ count: 8, activityKey: 'a2' }));
    expect(r2.created).toBe(true);
    expect(events().find((e) => e.id === r2.eventKey)?.count).toBe(8);
  });

  it('at decides the dedupe hour, createdAt is the time of raising', async () => {
    const r1 = await raiseEvent(burst({ count: 5, at: new Date('2026-12-14T09:50:00.000Z') }));
    const [e] = events();
    expect(e.dedupeKey).toMatch(/\|loginFailedBurst\|2026121409$/);
    expect(e.createdAt).toBe(zurichStoreDateTime(new Date('2026-12-14T10:15:00.000Z')));
    // the same hour of the last attempt aggregates; the hour of «now» is a different event
    const r2 = await raiseEvent(burst({ count: 6, at: new Date('2026-12-14T09:55:00.000Z'), activityKey: 'a2' }));
    expect(r2.eventKey).toBe(r1.eventKey);
    const r3 = await raiseEvent(burst({ count: 2, activityKey: 'a3' }));
    expect(r3.eventKey).not.toBe(r1.eventKey);
  });
});

describe('raiseEvent with a forced severity', () => {
  it('a new event takes it and keeps its score', async () => {
    const r = await raiseEvent(input({ score: 90, severity: 'info' }));
    expect(r.severity).toBe('info');
    expect(events()[0]).toMatchObject({ score: 90, severity: 'info' });
  });

  it('an open event keeps its own severity when it is higher', async () => {
    await raiseEvent(input({ score: 70 }));
    const r = await raiseEvent(input({ score: 90, severity: 'info' }));
    expect(r.severity).toBe('medium');
    expect(events()[0]).toMatchObject({ score: 90, severity: 'medium' });
  });

  it('a later raise without it takes the severity of the higher score', async () => {
    await raiseEvent(input({ score: 50, severity: 'info' }));
    const r = await raiseEvent(input({ score: 70 }));
    expect(r.severity).toBe('medium');
  });

  it('a later raise without it drops the observeOnly marker and keeps the other details', async () => {
    const observeOnly = { fields: { uid: 'u1', details: { functions: 'a', observeOnly: 'true' } } };
    await raiseEvent(input({ type: 'callDenied', score: 50, severity: 'info', ...observeOnly }));
    await raiseEvent(input({ type: 'callDenied', score: 70, fields: { uid: 'u1', details: { functions: 'b' } } }));
    const [e] = events();
    expect(e.severity).toBe('medium');
    expect(e.details).toEqual({ functions: 'a' });
  });

  it('a later raise with it keeps the observeOnly marker', async () => {
    const observeOnly = { fields: { uid: 'u1', details: { observeOnly: 'true' } } };
    await raiseEvent(input({ type: 'callDenied', score: 50, severity: 'info', ...observeOnly }));
    await raiseEvent(input({ type: 'callDenied', score: 50, severity: 'info', ...observeOnly }));
    expect(events()[0].details).toEqual({ observeOnly: 'true' });
  });
});
