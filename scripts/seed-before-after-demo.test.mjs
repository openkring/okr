import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ASSETS, SECTION_TYPE_ITEM, demoPage, horizontalSection, iconDoc, menuRow, parseArgs, planCategory, planChildren, verticalSection,
} from './seed-before-after-demo.logic.mjs';

test('two sections, one per orientation, both pictures are assets', () => {
  const sections = [horizontalSection(), verticalSection()];
  assert.deepEqual(sections.map((s) => s.properties.orientation), ['horizontal', 'vertical']);
  for (const s of sections) {
    assert.equal(s.type, 'before-after');
    for (const img of [s.properties.before, s.properties.after]) {
      assert.ok(ASSETS.some(([f]) => img.url.endsWith(f)), img.url);
    }
    assert.ok(s.properties.start >= 0 && s.properties.start <= 100);
  }
});

test('page lists the sections in order; the row opens the page', () => {
  const page = demoPage(['a', 'b']);
  assert.deepEqual(page.sections, ['a', 'b']);
  assert.equal(menuRow().url, '/private/before-after-demo/c-contentpage');
});

test('icon record points at the section set', () => {
  const doc = iconDoc(123, '20261213');
  assert.equal(doc.type, 'section');
  assert.equal(doc.fullPath, 'logo/section/before-after.svg');
  assert.equal(doc.size, 123);
});

test('category item appended once', () => {
  const plan = planCategory({ id: 'c', items: [{ name: 'imagemap', icon: 'map' }] });
  assert.equal(plan.action, 'update');
  assert.deepEqual(plan.items.at(-1), SECTION_TYPE_ITEM);
  assert.equal(planCategory({ id: 'c', items: plan.items }).action, 'skip');
  assert.equal(planCategory({ id: 'c', isArchived: true, items: [] }).action, 'warn');
});

test('children appended once', () => {
  assert.deepEqual(planChildren(['x'], 'y'), { action: 'update', menuItems: ['x', 'y'] });
  assert.equal(planChildren(['y'], 'y').action, 'skip');
});

test('parseArgs', () => {
  assert.ok(parseArgs([]).error);
  assert.equal(parseArgs(['--skip-upload']).apply, false);
  assert.equal(parseArgs(['--assets', 'x', '--before-release']).live, false);
  assert.ok(parseArgs(['--bogus']).error);
});
