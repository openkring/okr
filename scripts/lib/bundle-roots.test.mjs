import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dynamicImportersOf, pickRoots } from './bundle-roots.mjs';

const src = {
  'main-A.js': 'import"./chunk-1.js";import("./chunk-D.js")',
  'chunk-1.js': '',
  'chunk-D.js': 'var x=()=>[import(`./dashboard.page-Z.js`).then(m=>m.DashboardPage)]',
  'dashboard.page-Z.js': 'import{a}from"./chunk-1.js"',
  'other-E.js': 'import("./chunk-1.js")',
};
const files = [...Object.keys(src), 'main-A.js.map'];
const read = (f) => src[f];

test('dynamicImportersOf: backtick, double and single quotes', () => {
  assert.deepEqual(dynamicImportersOf('dashboard.page-Z.js', Object.keys(src), read), ['chunk-D.js']);
  const q = { 'a.js': 'import("./t.js")', 'b.js': "import('./t.js')", 'c.js': 'import"./t.js"', 't.js': '' };
  assert.deepEqual(dynamicImportersOf('t.js', Object.keys(q), (f) => q[f]), ['a.js', 'b.js']);
});

test('dynamicImportersOf: dots in the name are literal', () => {
  const q = { 'a.js': 'import(`./dashboardXpage-Z.js`)', 't.js': '' };
  assert.deepEqual(dynamicImportersOf('dashboard.page-Z.js', Object.keys(q), (f) => q[f]), []);
});

test('pickRoots: main + dashboard + the chunk that import()s the dashboard', () => {
  const { roots, error } = pickRoots(files, read);
  assert.equal(error, undefined);
  assert.deepEqual(roots.sort(), ['chunk-D.js', 'dashboard.page-Z.js', 'main-A.js']);
});

test('pickRoots: refuses when a root is missing', () => {
  assert.match(pickRoots(['chunk-D.js', 'dashboard.page-Z.js'], read).error, /main/);
  assert.match(pickRoots(['main-A.js'], read).error, /dashboard/);
  assert.match(pickRoots(['main-A.js', 'dashboard.page-Z.js'], read).error, /PageDispatcher/);
});
