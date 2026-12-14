import { test } from 'node:test';
import assert from 'node:assert/strict';

import { planYearlyUpdate } from './update.logic.mjs';

const muni = (nr, name, parentKey = 'ds-ch-1', extra = {}) => ({
  okey: `ch-${nr}`, type: 'city', parentKey, name, properties: [{ key: 'bfsNr', value: String(nr) }], ...extra,
});
const loc = (nr, slug, name, parentNr, formerNr) => ({
  okey: `chl-${parentNr}-${slug}`, type: 'locality', parentKey: `ch-${parentNr}`, name,
  properties: [{ key: 'bfsNr', value: String(formerNr) }],
});

test('no change yields no changes', () => {
  const rows = [muni(1, 'A'), loc(1, 'b', 'B', 1, 2)];
  assert.deepEqual(planYearlyUpdate(rows, rows, []), []);
});

test('a 2027 merger turns the absorbed municipality into a locality of the new one, keeping its okey', () => {
  const oldRows = [muni(10, 'Alt'), muni(11, 'Neu-Alt')];
  const newRows = [muni(12, 'Altneu'), loc(12, 'alt', 'Alt', 12, 10), loc(12, 'neu-alt', 'Neu-Alt', 12, 11)];
  const mutations = [
    { oldBfsNr: 10, oldName: 'Alt', newBfsNr: 12, date: '2027-01-01' },
    { oldBfsNr: 11, oldName: 'Neu-Alt', newBfsNr: 12, date: '2027-01-01' },
  ];
  const changes = planYearlyUpdate(oldRows, newRows, mutations);
  assert.deepEqual(changes.filter((c) => c.change === 'toLocality'), [
    { change: 'toLocality', okey: 'ch-10', type: 'locality', parentKey: 'ch-12', bfsNr: '10' },
    { change: 'toLocality', okey: 'ch-11', type: 'locality', parentKey: 'ch-12', bfsNr: '11' },
  ]);
  // the new municipality is created once, its localities are not duplicated
  assert.deepEqual(changes.filter((c) => c.change === 'create').map((c) => c.row.okey), ['ch-12']);
  assert.equal(changes.some((c) => c.change === 'orphan'), false);
});

test('chain of mergers resolves to the final municipality', () => {
  const oldRows = [muni(1, 'A'), muni(2, 'B')];
  const newRows = [muni(3, 'C')];
  const mutations = [
    { oldBfsNr: 1, oldName: 'A', newBfsNr: 2, date: '2027-01-01' },
    { oldBfsNr: 2, oldName: 'B', newBfsNr: 3, date: '2027-01-01' },
  ];
  const t = planYearlyUpdate(oldRows, newRows, mutations).filter((c) => c.change === 'toLocality');
  assert.deepEqual(t.map((c) => [c.okey, c.parentKey]), [['ch-1', 'ch-3'], ['ch-2', 'ch-3']]);
});

test('a municipality that vanishes without a mutation is an orphan, never deleted', () => {
  const changes = planYearlyUpdate([muni(1, 'A'), muni(2, 'B')], [muni(1, 'A')], []);
  assert.deepEqual(changes, [{ change: 'orphan', okey: 'ch-2' }]);
});

test('a mutation whose target does not exist is an orphan too', () => {
  const changes = planYearlyUpdate([muni(1, 'A')], [], [{ oldBfsNr: 1, oldName: 'A', newBfsNr: 9, date: '2027-01-01' }]);
  assert.deepEqual(changes, [{ change: 'orphan', okey: 'ch-1' }]);
});

test('a mutation onto itself (number lives on) is no merger', () => {
  const rows = [muni(5, 'Lüterkofen')];
  const named = [muni(5, 'Lüterkofen-Ichertswil')];
  const changes = planYearlyUpdate(rows, named, [{ oldBfsNr: 5, oldName: 'Lüterkofen', newBfsNr: 5, date: '2027-01-01' }]);
  assert.deepEqual(changes, [{ change: 'rename', okey: 'ch-5', name: 'Lüterkofen-Ichertswil', oldName: 'Lüterkofen' }]);
});

test('rename and reparent are detected by okey', () => {
  const changes = planYearlyUpdate([muni(1, 'A', 'ds-ch-1')], [muni(1, 'A2', 'ds-ch-2')], []);
  assert.deepEqual(changes, [
    { change: 'rename', okey: 'ch-1', name: 'A2', oldName: 'A' },
    { change: 'reparent', okey: 'ch-1', parentKey: 'ds-ch-2', oldParentKey: 'ds-ch-1' },
  ]);
});

test('new rows are created, regardless of array order', () => {
  const changes = planYearlyUpdate([muni(2, 'B'), muni(1, 'A')], [muni(1, 'A'), muni(3, 'C'), muni(2, 'B')], []);
  assert.deepEqual(changes.map((c) => [c.change, c.row?.okey]), [['create', 'ch-3']]);
});

test('a renumbering keeps the place and reports the new number', () => {
  const oldRows = [muni(10, 'Neckertal', 'ds-ch-1')];
  const newRows = [muni(20, 'Neckertal', 'ds-ch-1')];
  const changes = planYearlyUpdate(oldRows, newRows, [], [{ oldBfsNr: 10, oldName: 'Neckertal', newBfsNr: 20, date: '2027-01-01' }]);
  assert.deepEqual(changes, [{ change: 'renumber', okey: 'ch-10', newOkey: 'ch-20', bfsNr: '20' }]);
});

test('a merged municipality absorbed after a renumbering resolves through the renumbering', () => {
  const oldRows = [muni(1, 'A'), muni(2, 'B')];
  const newRows = [muni(30, 'B')];
  const changes = planYearlyUpdate(
    oldRows,
    newRows,
    [{ oldBfsNr: 1, oldName: 'A', newBfsNr: 2, date: '2027-01-01' }],
    [{ oldBfsNr: 2, oldName: 'B', newBfsNr: 30, date: '2027-01-01' }],
  );
  assert.deepEqual(changes, [
    { change: 'renumber', okey: 'ch-2', newOkey: 'ch-30', bfsNr: '30' },
    { change: 'toLocality', okey: 'ch-1', type: 'locality', parentKey: 'ch-30', bfsNr: '1' },
  ]);
});
