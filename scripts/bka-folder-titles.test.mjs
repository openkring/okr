import { test } from 'node:test';
import assert from 'node:assert/strict';

import { describeUpdate, FOLDER_TITLES, planFolderTitleUpdates } from './bka-folder-titles.logic.mjs';

const folder = (okey, name, extra = {}) => ({ okey, name, title: name, parents: ['bka-album'], isArchived: false, ...extra });

test('a folder in the map gets its title and sortOrder', () => {
  const plan = planFolderTitleUpdates([folder('id1', 'fruehling')]);
  assert.deepEqual(plan.updates, [{ okey: 'id1', name: 'fruehling', from: { title: 'fruehling', sortOrder: undefined }, to: { title: 'Frühling', sortOrder: 10 } }]);
});

test('the name matches case-insensitively (the live «London»)', () => {
  const [u] = planFolderTitleUpdates([folder('id2', 'London')]).updates;
  assert.deepEqual(u.to, { title: 'London', sortOrder: 20 });
});

test('a folder already as wanted is unchanged (idempotent re-run)', () => {
  const plan = planFolderTitleUpdates([folder('id1', 'natur', { title: 'Natur', sortOrder: 10 })]);
  assert.equal(plan.updates.length, 0);
  assert.deepEqual(plan.unchanged, [{ okey: 'id1', name: 'natur' }]);
});

test('only the sortOrder differs: one update', () => {
  const [u] = planFolderTitleUpdates([folder('id1', 'natur', { title: 'Natur', sortOrder: 99 })]).updates;
  assert.equal(describeUpdate(u).includes('title'), false);
  assert.match(describeUpdate(u), /sortOrder 99 → 10/);
});

test('unknown, archived and duplicate names are left alone', () => {
  const plan = planFolderTitleUpdates([
    folder('a', 'urlaub'),
    folder('b', 'paris', { isArchived: true }),
    folder('c', 'winter'),
    folder('d', 'Winter'),
  ]);
  assert.equal(plan.updates.length, 0);
  assert.deepEqual(plan.unknown, [{ okey: 'a', name: 'urlaub' }]);
  assert.deepEqual(plan.archived, [{ okey: 'b', name: 'paris' }]);
  assert.deepEqual(plan.ambiguous.map((f) => f.okey), ['c', 'd']);
});

test('map entries without a live folder are reported as missing', () => {
  const plan = planFolderTitleUpdates([folder('x', 'natur')], { natur: { title: 'Natur', sortOrder: 10 }, zuerichsee: { title: 'Zürichsee', sortOrder: 50 } });
  assert.deepEqual(plan.missing, ['zuerichsee']);
});

test('the map covers the 22 live folders: themes 10..70, galleries in multiples of 10', () => {
  const live = ['natur', 'jahreszeiten', 'schweiz', 'europa', 'usa', 'asien', 'afrika', 'flora', 'fauna', 'muster',
    'fruehling', 'sommer', 'herbst', 'winter', 'spanien', 'hellas', 'paris', 'istanbul', 'venedig', 'moskau', 'London', 'lissabon'];
  const plan = planFolderTitleUpdates(live.map((n, i) => folder(`id${i}`, n)));
  assert.equal(plan.updates.length, 22);
  assert.deepEqual(plan.unknown, []);
  const themes = ['natur', 'jahreszeiten', 'schweiz', 'europa', 'usa', 'asien', 'afrika'].map((n) => FOLDER_TITLES[n].sortOrder);
  assert.deepEqual(themes, [10, 20, 30, 40, 50, 60, 70]);
  for (const { sortOrder } of Object.values(FOLDER_TITLES)) assert.equal(sortOrder % 10, 0);
});
