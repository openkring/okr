import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SECTION_TYPE_ITEM, parseArgs, planCategory } from './seed-uhu-library-section-1188.logic.mjs';

test('category: appends the uhu-library item when missing', () => {
  const doc = { id: 'c1', items: [{ name: 'album', icon: 'album' }] };
  const p = planCategory(doc);
  assert.equal(p.action, 'update');
  assert.deepEqual(p.items, [{ name: 'album', icon: 'album' }, SECTION_TYPE_ITEM]);
  assert.deepEqual(SECTION_TYPE_ITEM, { name: 'uhu-library', icon: 'library' });
});

test('category: skips when the item is listed', () => {
  const doc = { id: 'c1', items: [{ name: 'uhu-library', icon: 'library' }] };
  assert.equal(planCategory(doc).action, 'skip');
});

test('category: warns when archived, tolerates missing items', () => {
  assert.equal(planCategory({ id: 'c1', items: [], isArchived: true }).action, 'warn');
  assert.deepEqual(planCategory({ id: 'c2' }).items, [SECTION_TYPE_ITEM]);
});

test('args: dry run by default', () => {
  assert.equal(parseArgs([]).apply, false);
  assert.equal(parseArgs(['--apply']).apply, true);
  assert.ok(parseArgs(['--x']).error);
});
