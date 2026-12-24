import assert from 'node:assert/strict';
import { test } from 'node:test';

import { VOICE_PARAGRAPH, parseArgs, planSection } from './add-privacy-voice-input-367.logic.mjs';

const doc = (...html) => ({ properties: { blocks: html.map((h, i) => ({ id: `b${i}`, type: 'text', html: h })) } });

test('appends the paragraph to the last text block and keeps the rest', () => {
  const p = planSection(doc('<p>a</p>', '<ul></ul>'));
  assert.equal(p.action, 'update');
  assert.deepEqual(p.blocks, [
    { id: 'b0', type: 'text', html: '<p>a</p>' },
    { id: 'b1', type: 'text', html: `<ul></ul>${VOICE_PARAGRAPH}` },
  ]);
});

test('a second run skips', () => {
  assert.equal(planSection({ properties: { blocks: planSection(doc('<p>a</p>')).blocks } }).action, 'skip');
});

test('missing, archived or empty sections are only reported', () => {
  assert.equal(planSection(undefined).action, 'warn');
  assert.equal(planSection({ ...doc('<p>a</p>'), isArchived: true }).action, 'warn');
  assert.equal(planSection({}).action, 'warn');
});

test('args: --apply only', () => {
  assert.deepEqual(parseArgs([]), { apply: false });
  assert.deepEqual(parseArgs(['--apply']), { apply: true });
  assert.ok(parseArgs(['--force']).error);
});
