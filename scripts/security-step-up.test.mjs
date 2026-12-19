import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeStepUp, parseStepUpArgs, runStepUp, stepUpDoc } from './security-step-up.logic.mjs';

const NOW = new Date('2026-12-19T10:00:00.000Z');
const memStore = (doc = null) => ({ doc, writes: 0, async read() { return this.doc; }, async write(d) { this.writes++; this.doc = d; } });

test('an unknown word, a missing command or an extra argument exits with an error', () => {
  assert.ok(parseStepUpArgs(['maybe']).error);
  assert.ok(parseStepUpArgs([]).error);
  assert.ok(parseStepUpArgs(['on', 'off']).error);
  assert.deepEqual(parseStepUpArgs(['on']), { cmd: 'on', dryRun: false });
  assert.deepEqual(parseStepUpArgs(['--dry-run', 'off']), { cmd: 'off', dryRun: true });
});

test('the doc is { enforce, at } and never carries expireAt', () => {
  assert.deepEqual(stepUpDoc(true, NOW), { enforce: true, at: NOW.toISOString() });
  assert.deepEqual(stepUpDoc(false, NOW), { enforce: false, at: NOW.toISOString() });
  assert.equal('expireAt' in stepUpDoc(true, NOW), false);
});

test('on and off write; --dry-run writes nothing', async () => {
  const store = memStore();
  await runStepUp(store, { cmd: 'on', dryRun: false }, NOW);
  assert.deepEqual(store.doc, { enforce: true, at: NOW.toISOString() });
  await runStepUp(store, { cmd: 'off', dryRun: false }, NOW);
  assert.equal(store.doc.enforce, false);
  const dry = memStore();
  const r = await runStepUp(dry, { cmd: 'on', dryRun: true }, NOW);
  assert.equal(dry.writes, 0);
  assert.equal(r.written, false);
});

test('status never writes and names the state', async () => {
  const store = memStore({ enforce: true, at: NOW.toISOString() });
  const r = await runStepUp(store, { cmd: 'status', dryRun: false }, NOW);
  assert.equal(store.writes, 0);
  assert.match(r.message, /enforce/);
  assert.match(describeStepUp(null), /observe/);
});
