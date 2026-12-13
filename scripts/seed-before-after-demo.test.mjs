import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ASSETS, demoArticle, demoBlocks, demoPage, menuRow, parseArgs, planChildren } from './seed-before-after-demo.logic.mjs';

test('one article with a horizontal and a vertical before/after block, both pictures are assets', () => {
  const blocks = demoBlocks().filter((b) => b.type === 'before-after');
  assert.deepEqual(blocks.map((b) => b.orientation), ['horizontal', 'vertical']);
  for (const b of blocks) {
    for (const img of [b.before, b.after]) assert.ok(ASSETS.some(([f]) => img.url.endsWith(f)), img.url);
    assert.ok(b.start >= 0 && b.start <= 100);
  }
  const ids = demoBlocks().map((b) => b.id);
  assert.equal(new Set(ids).size, ids.length);
  const article = demoArticle('20261213');
  assert.equal(article.type, 'article');
  assert.deepEqual(article.properties.blocks, demoBlocks());
});

test('page lists the sections in order; the row opens the page', () => {
  assert.deepEqual(demoPage(['a', 'b']).sections, ['a', 'b']);
  assert.equal(menuRow().url, '/private/before-after-demo/c-contentpage');
});

test('children appended once', () => {
  assert.deepEqual(planChildren(['x'], 'y'), { action: 'update', menuItems: ['x', 'y'] });
  assert.equal(planChildren(['y'], 'y').action, 'skip');
});

test('parseArgs', () => {
  assert.ok(parseArgs([]).error);
  assert.equal(parseArgs(['--skip-upload']).apply, false);
  assert.equal(parseArgs(['--assets', 'x', '--before-release']).live, false);
  assert.ok(parseArgs(['--no-picker']).error);
});
