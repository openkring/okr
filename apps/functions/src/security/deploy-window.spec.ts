import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SecurityCountersCollection } from '@okr/shared-models';
import { FakeFirestore } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));

import { DEPLOY_WINDOW_DOC, openWindowAt, windowKindAt, windowStateAt } from './deploy-window';

const T0 = Date.parse('2026-12-18T10:00:00.000Z');
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString();
const path = `${SecurityCountersCollection}/${DEPLOY_WINDOW_DOC}`;

let db: FakeFirestore;
beforeEach(() => { db = new FakeFirestore(); dbRef.current = db; });
const put = async (data: Record<string, unknown>) => { await db.doc(path).set(data); };

describe('openWindowAt', () => {
  it('returns the kind of an open window', async () => {
    await put({ kind: 'deploy', from: iso(0), until: iso(30) });
    expect(await openWindowAt(new Date(T0 + 10 * 60_000))).toBe('deploy');
  });

  it('counts an entry of an act inside a closed window, but not one after it', async () => {
    await put({ kind: 'maintenance', from: iso(0), until: iso(10) });
    expect(await openWindowAt(new Date(T0 + 5 * 60_000))).toBe('maintenance');
    expect(await openWindowAt(new Date(T0 + 11 * 60_000))).toBeNull();
  });

  it('also reads the previous window', async () => {
    await put({ kind: 'maintenance', from: iso(20), until: iso(40), previous: [{ kind: 'deploy', from: iso(0), until: iso(10) }] });
    expect(await openWindowAt(new Date(T0 + 5 * 60_000))).toBe('deploy');
    expect(await openWindowAt(new Date(T0 + 30 * 60_000))).toBe('maintenance');
    expect(await openWindowAt(new Date(T0 + 15 * 60_000))).toBeNull();
  });

  it('accepts an iso string or epoch milliseconds as the time', async () => {
    await put({ kind: 'deploy', from: iso(0), until: iso(30) });
    expect(await openWindowAt(iso(5))).toBe('deploy');
    expect(await openWindowAt(T0 + 5 * 60_000)).toBe('deploy');
    expect(await openWindowAt('not a date')).toBeNull();
  });

  it('is null when the doc is missing', async () => {
    expect(await openWindowAt(new Date(T0))).toBeNull();
  });

  it('is null when the doc is expired', async () => {
    await put({ kind: 'deploy', from: iso(-60), until: iso(-30) });
    expect(await openWindowAt(new Date(T0))).toBeNull();
  });

  it('is null when the read fails', async () => {
    dbRef.current = { collection: () => { throw new Error('unavailable'); } };
    expect(await openWindowAt(new Date(T0))).toBeNull();
  });

  it('is null when the read hangs', async () => {
    vi.useFakeTimers();
    dbRef.current = { collection: () => ({ doc: () => ({ get: () => new Promise(() => undefined) }) }) };
    const result = openWindowAt(new Date(T0));
    await vi.advanceTimersByTimeAsync(2500);
    expect(await result).toBeNull();
    vi.useRealTimers();
  });
});

describe('windowStateAt', () => {
  it('names the open window, and none when there is no window', async () => {
    expect(await windowStateAt(new Date(T0))).toBe('none');
    await put({ kind: 'deploy', from: iso(-10), until: iso(10) });
    expect(await windowStateAt(new Date(T0))).toBe('deploy');
    expect(await windowStateAt(new Date(T0 + 11 * 60_000))).toBe('none');
  });

  it('is none when every stored window is valid and over', async () => {
    await put({ kind: 'deploy', from: iso(-30), until: iso(-20), previous: [{ kind: 'maintenance', from: iso(-60), until: iso(-40) }, { kind: 'deploy', from: iso(-90), until: iso(-80), id: 'x' }] });
    expect(await windowStateAt(new Date(T0))).toBe('none');
  });

  it.each([
    ['an empty doc', {}],
    ['an unknown kind', { kind: 'party', from: iso(-30), until: iso(-20) }],
    ['a bad time', { kind: 'deploy', from: 'soon', until: iso(-20) }],
    ['until before from', { kind: 'deploy', from: iso(-20), until: iso(-30) }],
    ['a malformed previous window', { kind: 'deploy', from: iso(-30), until: iso(-20), previous: [{ kind: 'deploy' }] }],
    ['a previous that is no list of windows', { kind: 'deploy', from: iso(-30), until: iso(-20), previous: 'x' }],
  ])('is unknown for %s', async (_name, doc) => {
    await put(doc);
    expect(await windowStateAt(new Date(T0))).toBe('unknown');
    expect(await openWindowAt(new Date(T0))).toBeNull();
  });

  it('is unknown when the read fails or the time is invalid', async () => {
    expect(await windowStateAt('nonsense')).toBe('unknown');
    dbRef.current = { collection: () => { throw new Error('unavailable'); } };
    expect(await windowStateAt(new Date(T0))).toBe('unknown');
  });

  it('is unknown when the read hangs, after the given time', async () => {
    vi.useFakeTimers();
    dbRef.current = { collection: () => ({ doc: () => ({ get: () => new Promise(() => undefined) }) }) };
    let state = '';
    void windowStateAt(new Date(T0), 10_000).then((s) => { state = s; });
    await vi.advanceTimersByTimeAsync(9_900);
    expect(state).toBe('');
    await vi.advanceTimersByTimeAsync(200);
    expect(state).toBe('unknown');
    vi.useRealTimers();
  });
});

describe('windowKindAt', () => {
  it('finds a window that stayed open behind newer ones, as security-window.mjs stores them', () => {
    const doc = { kind: 'deploy', from: iso(30), until: iso(40), id: 'b', previous: [{ kind: 'deploy', from: iso(5), until: iso(20), id: 'a' }, { kind: 'maintenance', from: iso(0), until: iso(120) }] };
    expect(windowKindAt(doc, T0 + 10 * 60_000)).toBe('deploy');
    expect(windowKindAt(doc, T0 + 100 * 60_000)).toBe('maintenance');
  });

  it('ignores the part of a window beyond 120 minutes after from', () => {
    const doc = { kind: 'maintenance', from: iso(0), until: iso(600) };
    expect(windowKindAt(doc, T0 + 119 * 60_000)).toBe('maintenance');
    expect(windowKindAt(doc, T0 + 121 * 60_000)).toBeNull();
  });

  it.each([
    ['null', null],
    ['a string', 'x'],
    ['an empty object', {}],
    ['an unknown kind', { kind: 'party', from: iso(0), until: iso(10) }],
    ['a bad from', { kind: 'deploy', from: 'soon', until: iso(10) }],
    ['numbers instead of strings', { kind: 'deploy', from: 1, until: 9e12 }],
    ['until before from', { kind: 'deploy', from: iso(10), until: iso(0) }],
  ])('treats %s as no window', (_name, doc) => {
    expect(windowKindAt(doc, T0 + 5 * 60_000)).toBeNull();
  });
});
