import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SECTION_TYPE_ITEM, parseArgs, planCategory } from './seed-vector-section-1239.logic.mjs';

test('category: appends the vector item when missing', () => {
  const doc = { id: 'c1', items: [{ name: 'album', icon: 'album' }] };
  const p = planCategory(doc);
  assert.equal(p.action, 'update');
  assert.deepEqual(p.items, [{ name: 'album', icon: 'album' }, SECTION_TYPE_ITEM]);
  assert.deepEqual(SECTION_TYPE_ITEM, { name: 'vector', icon: 'edit' });
});

test('category: skips when the item is listed', () => {
  assert.equal(planCategory({ id: 'c1', items: [{ name: 'vector', icon: 'x' }] }).action, 'skip');
});

test('category: warns when archived, tolerates missing items', () => {
  assert.equal(planCategory({ id: 'c1', items: [], isArchived: true }).action, 'warn');
  assert.equal(planCategory({ id: 'c1' }).action, 'update');
});

test('args: --apply only', () => {
  assert.deepEqual(parseArgs([]), { apply: false });
  assert.deepEqual(parseArgs(['--apply']), { apply: true });
  assert.ok(parseArgs(['--force']).error);
});
