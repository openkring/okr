import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_MINUTES, capMinutes, closeReport, closeWindow, closedDoc, deployMinutes, openWindow, openWindows, openedDoc, parseWindowArgs, readWindow, tryClose, tryOpen, windowKindAt,
} from './security-window.logic.mjs';

const T0 = new Date('2026-12-18T10:00:00.000Z');
const at = (min, base = T0) => new Date(base.getTime() + min * 60_000);
const iso = (d) => d.toISOString();

/** an in-memory store with the same update(fn) contract as the admin store */
const memStore = (doc = null) => ({
  doc,
  async update(fn) { const next = fn(this.doc); if (next) this.doc = next; return next; },
});

test('a window caps at 120 minutes', async () => {
  assert.equal(capMinutes(500), MAX_MINUTES);
  assert.equal(capMinutes(0), null);
  assert.equal(capMinutes('x'), null);
  const store = memStore();
  const doc = await openWindow(store, 'maintenance', 999, T0);
  assert.equal(doc.until, iso(at(120)));
  assert.equal(deployMinutes(2000, 20, 60), MAX_MINUTES);
  assert.ok(deployMinutes(3, 20, 60) < 30);
});

test('open rejects a bad kind or duration without writing', async () => {
  const store = memStore();
  await assert.rejects(openWindow(store, 'party', 10, T0));
  await assert.rejects(openWindow(store, 'deploy', 0, T0));
  assert.equal(store.doc, null);
});

test('close after open leaves until <= now and keeps from', async () => {
  const store = memStore();
  await openWindow(store, 'deploy', 60, T0);
  const closeAt = at(10);
  await closeWindow(store, closeAt);
  assert.equal(store.doc.from, iso(T0));
  assert.ok(Date.parse(store.doc.until) <= closeAt.getTime());
  // an entry of an act done inside the window still counts later; one after the close does not
  assert.equal(windowKindAt(store.doc, at(5).getTime()), 'deploy');
  assert.equal(windowKindAt(store.doc, at(11).getTime()), null);
});

test('close at the very moment of opening still ends the window', async () => {
  const store = memStore();
  await openWindow(store, 'deploy', 60, T0);
  await closeWindow(store, T0);
  assert.ok(Date.parse(store.doc.until) < at(1).getTime());
});

test('close does nothing without or after a window, or for another kind', async () => {
  assert.equal(closedDoc(null, T0), null);
  const open = openedDoc(null, 'maintenance', 30, T0);
  assert.equal(closedDoc(open, at(40)), null);
  assert.equal(closedDoc(open, at(5), { kind: 'deploy' }), null);
  assert.ok(closedDoc(open, at(5), { kind: 'maintenance' }));
});

test('windows in a row are all kept for late entries', () => {
  const first = openedDoc(null, 'deploy', 20, T0);
  const closed = closedDoc(first, at(10));
  const second = openedDoc(closed, 'maintenance', 30, at(11));
  assert.equal(second.kind, 'maintenance');
  assert.deepEqual(second.previous, [{ kind: 'deploy', from: iso(T0), until: iso(at(10)) }]);
  assert.equal(windowKindAt(second, at(5).getTime()), 'deploy');
  assert.equal(windowKindAt(second, at(15).getTime()), 'maintenance');
  assert.equal(windowKindAt(second, at(10.5).getTime()), null);
  const third = openedDoc(second, 'deploy', 5, at(50));
  assert.equal(windowKindAt(third, at(5).getTime()), 'deploy');
  assert.equal(windowKindAt(third, at(15).getTime()), 'maintenance');
  assert.ok(third.previous.every((w) => w.previous === undefined), 'previous never nests');
  // a day later they are gone
  assert.equal(openedDoc(third, 'deploy', 5, at(26 * 60)).previous, undefined);
});

test('refreshing an open window of the same kind extends it and keeps from', () => {
  const first = openedDoc(null, 'deploy', 20, T0);
  const again = openedDoc(first, 'deploy', 20, at(15));
  assert.equal(again.from, iso(T0));
  assert.equal(again.until, iso(at(35)));
  assert.equal(again.previous, undefined);
  // never shortens
  assert.equal(openedDoc(first, 'deploy', 1, at(5)).until, iso(at(20)));
});

test('a refresh that would pass 120 minutes from `from` starts a new window', () => {
  const first = openedDoc(null, 'deploy', 120, T0);
  const next = openedDoc(first, 'deploy', 30, at(100));
  assert.equal(next.from, iso(at(100)));
  assert.equal(next.previous[0].from, iso(T0));
  assert.equal(windowKindAt(next, at(110).getTime()), 'deploy');
  assert.equal(windowKindAt(next, at(60).getTime()), 'deploy');
});

test('maintenance, then a deploy of three batches, its close, then close', async () => {
  const store = memStore();
  const kindAt = (min) => windowKindAt(store.doc, at(min).getTime());
  const openAt = (min) => openWindows(store.doc, at(min)).map((w) => w.kind);
  await openWindow(store, 'maintenance', 120, T0);
  // deploy-functions.mjs opens for the whole deploy and again before every batch; the third one no longer fits into 120 minutes
  for (const [min, minutes] of [[5, 110], [6, 110], [40, 80], [75, 60]]) await openWindow(store, 'deploy', minutes, at(min), 'functions-1');
  assert.deepEqual(openAt(80).sort(), ['deploy', 'deploy', 'maintenance']);
  const deployClose = await closeWindow(store, at(90), { kind: 'deploy', id: 'functions-1' });
  assert.equal(deployClose.ended.length, 2);
  assert.deepEqual(openAt(91), ['maintenance']);
  assert.equal(kindAt(100), 'maintenance');
  const done = await closeWindow(store, at(100));
  assert.deepEqual([done.ended.length, done.open.length], [1, 0]);
  assert.deepEqual(openAt(100.1), []);
  assert.equal(kindAt(100.1), null);
  for (const min of [2, 50, 95]) assert.ok(kindAt(min), `an act at minute ${min} stays covered`);
  assert.match(closeReport(done).join(), /1 security window\(s\) closed: maintenance/);
});

test('close ends a renewed window and the one before it', async () => {
  const store = memStore();
  await openWindow(store, 'maintenance', 120, T0);
  await openWindow(store, 'maintenance', 60, at(90));
  assert.equal(openWindows(store.doc, at(91)).length, 2);
  await closeWindow(store, at(100));
  assert.equal(windowKindAt(store.doc, at(101).getTime()), null);
});

test('closing a deploy does not cut off another one, whoever opened first', async () => {
  for (const [first, second] of [['a', 'b'], ['b', 'a']]) {
    const store = memStore();
    await openWindow(store, 'deploy', 30, T0, first);
    await openWindow(store, 'deploy', 30, at(5), second);
    await openWindow(store, 'deploy', 30, at(10), first);
    await closeWindow(store, at(12), { kind: 'deploy', id: 'a' });
    assert.equal(windowKindAt(store.doc, at(13).getTime()), 'deploy');
    assert.deepEqual(openWindows(store.doc, at(13)).map((w) => w.id), ['b']);
  }
});

test('close of one kind says which window stays open and until when', async () => {
  const store = memStore();
  await openWindow(store, 'maintenance', 60, T0);
  await openWindow(store, 'deploy', 30, at(1), 'a');
  const r = await closeWindow(store, at(2), { kind: 'maintenance' });
  assert.deepEqual(closeReport(r), ['1 security window(s) closed: maintenance', `STILL OPEN: deploy window from ${iso(at(1))} until ${iso(at(31))}`]);
  const none = await closeWindow(store, at(50));
  assert.deepEqual(closeReport(none), ['no security window closed']);
});

test('the reader ignores the part of a stored window beyond 120 minutes after from', () => {
  const doc = { kind: 'maintenance', from: iso(T0), until: iso(at(600)) };
  assert.equal(windowKindAt(doc, at(119).getTime()), 'maintenance');
  assert.equal(windowKindAt(doc, at(121).getTime()), null);
});

test('the reader is fail-closed on missing, expired and malformed docs', () => {
  const ms = at(5).getTime();
  assert.equal(windowKindAt(null, ms), null);
  assert.equal(windowKindAt(undefined, ms), null);
  assert.equal(windowKindAt('x', ms), null);
  assert.equal(windowKindAt({}, ms), null);
  assert.equal(windowKindAt({ kind: 'party', from: iso(T0), until: iso(at(10)) }, ms), null);
  assert.equal(windowKindAt({ kind: 'deploy', from: 'soon', until: iso(at(10)) }, ms), null);
  assert.equal(windowKindAt({ kind: 'deploy', from: iso(at(10)), until: iso(T0) }, ms), null);
  assert.equal(windowKindAt({ kind: 'deploy', from: iso(T0), until: iso(at(3)) }, ms), null);
  assert.equal(windowKindAt({ kind: 'deploy', from: iso(T0), until: iso(at(10)) }, NaN), null);
  assert.equal(readWindow({ kind: 'deploy', from: 5, until: 9 }), null);
});

test('a failure to write the window warns and does not throw', async () => {
  const warnings = [];
  const broken = { update: async () => { throw new Error('PERMISSION_DENIED'); } };
  assert.equal(await tryOpen(broken, 'deploy', 30, { warn: (m) => warnings.push(m) }), false);
  assert.equal(await tryClose(broken, { warn: (m) => warnings.push(m) }), false);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /PERMISSION_DENIED/);
});

test('a hanging write is given up after the timeout', async () => {
  const hanging = { update: () => new Promise(() => {}) };
  const warnings = [];
  assert.equal(await tryOpen(hanging, 'deploy', 30, { warn: (m) => warnings.push(m), timeoutMs: 20 }), false);
  assert.match(warnings[0], /timed out/);
});

test('tryOpen writes through a working store', async () => {
  const store = memStore();
  assert.equal(await tryOpen(store, 'deploy', 30, { now: T0 }), true);
  assert.equal(store.doc.kind, 'deploy');
});

test('parseWindowArgs', () => {
  assert.deepEqual(parseWindowArgs(['open', 'maintenance', '45']), { cmd: 'open', kind: 'maintenance', minutes: 45, capped: false, id: undefined });
  assert.deepEqual(parseWindowArgs(['open', 'deploy', '45', '--id', 'x-1']), { cmd: 'open', kind: 'deploy', minutes: 45, capped: false, id: 'x-1' });
  assert.deepEqual(parseWindowArgs(['close', '--id', 'x-1']), { cmd: 'close', kind: undefined, id: 'x-1' });
  assert.ok(parseWindowArgs(['close', '--id']).error);
  assert.equal(parseWindowArgs(['open', 'maintenance', '500']).minutes, 120);
  assert.equal(parseWindowArgs(['open', 'maintenance', '500']).capped, true);
  assert.ok(parseWindowArgs(['open', 'maintenance']).error);
  assert.ok(parseWindowArgs(['open', 'x', '5']).error);
  assert.deepEqual(parseWindowArgs(['close']), { cmd: 'close', kind: undefined, id: undefined });
  assert.ok(parseWindowArgs(['close', 'x']).error);
  assert.ok(parseWindowArgs([]).error);
});
