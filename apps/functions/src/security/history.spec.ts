import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canonicalHistoryEntry } from '@okr/security-event-util';
import type { SecurityEventHistoryEntry } from '@okr/shared-models';
import { FakeFirestore } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => dbRef.current }));

import { appendHistory, chainedEntry, readHistory, verifyHistory } from './history';

const EVENT = 'security-events/e1';
let db: FakeFirestore;

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  db.seed(EVENT, { type: 'export', status: 'open', historyCount: 0, historyHash: '' });
});

const note = (text: string) => ({ by: 'u1', kind: 'note' as const, text, details: {} });

describe('appendHistory', () => {
  it('starts the chain with an empty prevHash and a sha256 over the canonical entry', async () => {
    await appendHistory('e1', note('erste Notiz'));
    expect(db.ids(`${EVENT}/history`)).toEqual(['000001']);
    const e = db.dump(`${EVENT}/history/000001`) as unknown as SecurityEventHistoryEntry;
    expect(e.prevHash).toBe('');
    expect(e.at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    expect(e.hash).toBe(createHash('sha256').update(canonicalHistoryEntry(e)).digest('hex'));
    expect(db.dump(EVENT)).toMatchObject({ historyCount: 1, historyHash: e.hash });
  });

  it('links each entry to the hash of the previous one', async () => {
    await appendHistory('e1', note('a'));
    await appendHistory('e1', note('b'));
    const first = db.dump(`${EVENT}/history/000001`) as unknown as SecurityEventHistoryEntry;
    const second = db.dump(`${EVENT}/history/000002`) as unknown as SecurityEventHistoryEntry;
    expect(second.prevHash).toBe(first.hash);
  });

  it('writes an event patch in the same transaction as the entry', async () => {
    await appendHistory('e1', note('a'), { legalHold: true });
    expect(db.dump(EVENT)).toMatchObject({ legalHold: true, historyCount: 1 });
    expect(db.commits).toBe(1);
  });

  it('records the status read inside the transaction when the patch is a function', async () => {
    db.tamper(EVENT, { status: 'acknowledged' }); // changed after the caller read the event
    await appendHistory('e1', { by: 'op', kind: 'statusChanged', text: 't', details: { action: 'x' } }, (ev) => ({
      patch: { status: 'actioned' },
      entry: { details: { from: String(ev['status']), to: 'actioned' } },
    }));
    expect(db.dump(EVENT)).toMatchObject({ status: 'actioned' });
    const e = db.dump(`${EVENT}/history/000001`) as unknown as SecurityEventHistoryEntry;
    expect(e.details).toEqual({ action: 'x', from: 'acknowledged', to: 'actioned' });
    expect(await verifyHistory('e1')).toEqual({ ok: true });
  });

  it('fails for an unknown event', async () => {
    await expect(appendHistory('nope', note('x'))).rejects.toThrow();
  });

  it('never overwrites an existing entry', async () => {
    db.seed(`${EVENT}/history/000001`, { text: 'schon da' }); // the head on the event says 0
    await expect(appendHistory('e1', note('a'))).rejects.toThrow(/ALREADY_EXISTS/);
    expect(db.dump(`${EVENT}/history/000001`)).toEqual({ text: 'schon da' });
    expect(db.dump(EVENT)).toMatchObject({ historyCount: 0 });
  });

  it('chains correctly under two concurrent appends', async () => {
    db.holdCommits(2); // both transactions read the event before either commits
    await Promise.all([appendHistory('e1', note('a')), appendHistory('e1', note('b'))]);
    expect(db.retries).toBe(1);
    expect(db.ids(`${EVENT}/history`)).toEqual(['000001', '000002']);
    const texts = ['000001', '000002'].map((id) => (db.dump(`${EVENT}/history/${id}`) as { text: string }).text);
    expect(texts.sort()).toEqual(['a', 'b']);
    expect(await verifyHistory('e1')).toEqual({ ok: true });
  });
});

describe('appendHistory: the stored chain', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-14T10:15:00.000Z')); });
  afterEach(() => { vi.useRealTimers(); });

  it('keeps ids, fields and hashes of an event history byte-identical', async () => {
    await appendHistory('e1', { by: 'op', kind: 'action', text: 'Abmelden erzwungen', details: { outcome: 'ok', action: 'forceLogout' } });
    await appendHistory('e1', note('zweite'), { legalHold: true });
    expect(JSON.stringify(db.dump(`${EVENT}/history/000001`))).toBe('{"by":"op","kind":"action","text":"Abmelden erzwungen","details":{"outcome":"ok","action":"forceLogout"},"at":"2026-12-14T10:15:00.000Z","prevHash":"","hash":"9a8dddc4c0b406adc72108f6dbfab0e451364c7d3b85e9e050290541d7a83f5b"}');
    expect(JSON.stringify(db.dump(`${EVENT}/history/000002`))).toBe('{"by":"u1","kind":"note","text":"zweite","details":{},"at":"2026-12-14T10:15:00.000Z","prevHash":"9a8dddc4c0b406adc72108f6dbfab0e451364c7d3b85e9e050290541d7a83f5b","hash":"775cc39a0a672897f81c125f7a299cf6fddffb1f8d5dc3a6b0581e885ea4c441"}');
    expect(JSON.stringify(db.dump(EVENT))).toBe('{"type":"export","status":"open","historyCount":2,"historyHash":"775cc39a0a672897f81c125f7a299cf6fddffb1f8d5dc3a6b0581e885ea4c441","legalHold":true}');
  });
});

describe('verifyHistory', () => {
  beforeEach(async () => {
    for (const t of ['a', 'b', 'c']) await appendHistory('e1', note(t));
  });

  it('accepts an untouched chain', async () => {
    expect(await verifyHistory('e1')).toEqual({ ok: true });
  });

  it('accepts an event without history', async () => {
    db.seed('security-events/e2', { historyCount: 0, historyHash: '' });
    expect(await verifyHistory('e2')).toEqual({ ok: true });
  });

  it('stays ok while an append runs concurrently', async () => {
    db.holdCommits(2);
    const [res] = await Promise.all([verifyHistory('e1'), appendHistory('e1', note('d'))]);
    expect(res).toEqual({ ok: true });
    expect(await verifyHistory('e1')).toEqual({ ok: true });
  });

  it('detects an edited entry', async () => {
    db.tamper(`${EVENT}/history/000002`, { text: 'geändert' });
    expect(await verifyHistory('e1')).toEqual({ ok: false, brokenAt: 2 });
  });

  it('detects an edited entry whose hash was recomputed (the next link breaks)', async () => {
    const path = `${EVENT}/history/000002`;
    const e = { ...(db.dump(path) as unknown as SecurityEventHistoryEntry), text: 'geändert' };
    db.tamper(path, { text: e.text, hash: createHash('sha256').update(canonicalHistoryEntry(e)).digest('hex') });
    expect(await verifyHistory('e1')).toEqual({ ok: false, brokenAt: 3 });
  });

  it('detects a deleted middle entry', async () => {
    db.remove(`${EVENT}/history/000002`);
    expect(await verifyHistory('e1')).toEqual({ ok: false, brokenAt: 2 });
  });

  it('detects a deleted last entry via the head stored on the event', async () => {
    db.remove(`${EVENT}/history/000003`);
    expect(await verifyHistory('e1')).toEqual({ ok: false, brokenAt: 3 });
  });
});

describe('readHistory', () => {
  const owner = () => db.collection('security').doc('lock') as unknown as Parameters<typeof readHistory>[0];
  const seedLock = (): void => {
    const first = chainedEntry(note('a'), '');
    const second = chainedEntry(note('b'), first.hash);
    db.seed('security/lock/history/000001', { ...first });
    db.seed('security/lock/history/000002', { ...second });
  };

  it('gives the entries with the check of the same read', async () => {
    await appendHistory('e1', note('a'));
    const res = await readHistory(db.doc(EVENT) as unknown as Parameters<typeof readHistory>[0]);
    expect(res).toMatchObject({ check: { ok: true }, head: { count: 1 }, entries: [{ id: '000001', entry: { text: 'a' } }] });
  });

  it('checks the links of a history whose owner keeps no head, also when the owner is gone', async () => {
    seedLock();
    expect((await readHistory(owner(), { headOnOwner: false })).check).toEqual({ ok: true });
    db.tamper('security/lock/history/000001', { text: 'x' });
    expect((await readHistory(owner(), { headOnOwner: false })).check).toEqual({ ok: false, brokenAt: 1 });
  });

  it('cannot tell a missing last entry without a head', async () => {
    seedLock();
    db.remove('security/lock/history/000002');
    expect((await readHistory(owner(), { headOnOwner: false })).check).toEqual({ ok: true });
  });
});
