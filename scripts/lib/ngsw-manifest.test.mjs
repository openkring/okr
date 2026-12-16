import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prefetchFiles } from './ngsw-manifest.mjs';
import { staticClosure } from './bundle-roots.mjs';

const manifest = () => ({
  appData: { version: '1.0.0' },
  assetGroups: [
    { name: 'app-shell', installMode: 'prefetch', urls: ['/index.html'] },
    { name: 'app-scripts', installMode: 'lazy', urls: ['/chunk-1.js', '/lazy.js', '/main-A.js'] },
  ],
  hashTable: { '/index.html': 'a', '/chunk-1.js': 'b', '/lazy.js': 'c', '/main-A.js': 'd' },
});

test('prefetchFiles moves the start scripts and leaves the rest lazy', () => {
  const out = prefetchFiles(manifest(), ['main-A.js', 'chunk-1.js']);
  assert.deepEqual(out.assetGroups.map((g) => g.urls), [['/index.html', '/main-A.js', '/chunk-1.js'], ['/lazy.js']]);
  assert.deepEqual(out.hashTable, manifest().hashTable);
  assert.deepEqual(out.appData, manifest().appData);
});

test('prefetchFiles refuses an unhashed file and a missing prefetch group', () => {
  assert.throws(() => prefetchFiles(manifest(), ['gone.js']), /hashTable/);
  const m = manifest();
  m.assetGroups.shift();
  assert.throws(() => prefetchFiles(m, ['main-A.js']), /app-shell/);
});

test('staticClosure follows static edges only, skips missing files, names the parent', () => {
  const src = { 'm.js': 'import"./a.js";import("./lazy.js")', 'a.js': 'export*from"./b.js";import{x}from"./gone.js"', 'b.js': 'import"./m.js"', 'lazy.js': '' };
  const { files, parent } = staticClosure(['m.js'], (f) => src[f]);
  assert.deepEqual(files, ['m.js', 'a.js', 'b.js']);
  assert.equal(parent.get('b.js'), 'a.js');
});
