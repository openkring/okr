import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ASSETS, SECTION_TYPE_ITEM, aussichtsturmSection, hausASection, menuDocs, panTiltToPct, parseArgs, planCategory, planChildren, testPage,
} from './seed-imagemap-test-1205.logic.mjs';

const inRange = (c) => c.every((v) => Number.isFinite(v) && v >= 0 && v <= 100);

test('Haus A: eight flat polygons, table columns, every value file is an asset', () => {
  const s = hausASection();
  assert.equal(s.type, 'imagemap');
  assert.equal(s.properties.panel, 'table');
  assert.deepEqual(s.properties.areas.map((a) => a.label), ['A001', 'A002', 'A101', 'A102', 'A103', 'A201', 'A202', 'A203']);
  for (const a of s.properties.areas) {
    assert.equal(a.shape, 'polygon');
    assert.ok(a.coords.length >= 6 && a.coords.length % 2 === 0, a.label);
    assert.ok(inRange(a.coords), a.label);
    assert.ok(ASSETS.some(([f]) => a.values.grundriss.endsWith(f)), a.values.grundriss);
  }
  const keys = s.properties.columns.map((c) => c.key);
  assert.equal(new Set(keys).size, keys.length);
});

test('Aussichtsturm: six points with a view image each', () => {
  const s = aussichtsturmSection();
  assert.equal(s.properties.panel, 'image');
  assert.equal(s.properties.areas.length, 6);
  for (const a of s.properties.areas) {
    assert.equal(a.shape, 'point');
    assert.equal(a.coords.length, 2);
    assert.ok(inRange(a.coords), a.label);
    assert.ok(ASSETS.some(([f]) => a.image.url.endsWith(f)), a.image.url);
  }
});

test('panTiltToPct: centre and the A202 hotspot', () => {
  assert.deepEqual(panTiltToPct(0, 0), [50, 50]);
  assert.deepEqual(panTiltToPct(-41.13, 24.94), [72.85, 25.36]);
});

test('page lists both sections; menu sub lists the row', () => {
  assert.deepEqual(testPage(['a', 'b']).sections, ['a', 'b']);
  const { sub, row } = menuDocs();
  assert.deepEqual(sub.menuItems, [row.name]);
  assert.equal(row.url, '/private/imagemap-test/c-contentpage');
});

test('planCategory and planChildren', () => {
  assert.equal(planCategory({ id: 'c', items: [] }).action, 'update');
  assert.deepEqual(planCategory({ id: 'c', items: [] }).items, [SECTION_TYPE_ITEM]);
  assert.equal(planCategory({ id: 'c', items: [SECTION_TYPE_ITEM] }).action, 'skip');
  assert.deepEqual(planChildren(['x'], 'y'), { action: 'update', menuItems: ['x', 'y'] });
  assert.equal(planChildren(['y'], 'y').action, 'skip');
});

test('parseArgs', () => {
  assert.ok(parseArgs([]).error);
  assert.deepEqual(parseArgs(['--assets', '/a', '--apply']), { apply: true, assets: '/a', skipUpload: false, live: true, picker: true });
  assert.equal(parseArgs(['--skip-upload', '--no-picker']).picker, false);
  assert.equal(parseArgs(['--skip-upload', '--before-release']).live, false);
  assert.ok(parseArgs(['--nope', '--skip-upload']).error);
});
