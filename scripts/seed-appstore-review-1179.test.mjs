import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SEED_BATCH, addDays, buildDocs, parseArgs, planConfig, planDoc } from './seed-appstore-review-1179.logic.mjs';

const TODAY = '20261228';

test('dry run is the default and only demo tenants are accepted', () => {
  assert.deepEqual(parseArgs([]), { apply: false, tenants: ['okr', 'kring'] });
  assert.deepEqual(parseArgs(['--tenant=okr', '--apply']), { apply: true, tenants: ['okr'] });
  assert.ok(parseArgs(['--tenant=bkg']).error);
  assert.ok(parseArgs(['--aply']).error);
  assert.throws(() => buildDocs('scs', TODAY));
});

test('addDays crosses the year', () => assert.equal(addDays(TODAY, 7), '20270104'));

test('every document is tenant-locked, marked and unique', () => {
  const docs = buildDocs('okr', TODAY);
  assert.equal(new Set(docs.map((d) => d.path)).size, docs.length);
  for (const d of docs) {
    assert.deepEqual(d.data.tenants, ['okr']);
    assert.equal(d.data.seedBatch, SEED_BATCH);
  }
});

test('no account can be opened: no users doc, no address, only group memberships', () => {
  const docs = buildDocs('kring', TODAY);
  assert.ok(!docs.some((d) => /^(users|addresses|address-directory)\//.test(d.path)));
  for (const d of docs.filter((x) => x.path.startsWith('memberships/'))) assert.equal(d.data.orgModelType, 'group');
});

test('the group is written before its memberships and all events lie in the future', () => {
  const docs = buildDocs('okr', TODAY);
  const paths = docs.map((d) => d.path);
  assert.ok(paths.findIndex((p) => p.startsWith('groups/')) < paths.findIndex((p) => p.startsWith('memberships/')));
  assert.ok(docs.filter((d) => d.path.startsWith('calevents/')).every((d) => d.data.startDate > TODAY));
});

test('existing documents: ours are skipped, past dates move, foreign ones only warn', () => {
  const event = buildDocs('okr', TODAY).find((d) => d.path.startsWith('calevents/'));
  assert.equal(planDoc(event, undefined, TODAY).action, 'create');
  assert.equal(planDoc(event, event.data, TODAY).action, 'skip');
  const moved = planDoc(event, { ...event.data, startDate: '20261201' }, TODAY);
  assert.deepEqual(moved.patch, { startDate: event.data.startDate, index: event.data.index });
  assert.equal(planDoc(event, { name: 'x' }, TODAY).action, 'warn');
});

test('config: sets what differs, removes the AI blocks, then skips', () => {
  const p = planConfig('okr', { enabledFeatures: ['chat', 'expense', 'instruments'] });
  assert.deepEqual(p.set, { listedInPortal: true, accountDeletion: 'request' });
  assert.deepEqual(p.removeBlocks, ['expense', 'instruments']);
  assert.equal(planConfig('okr', { listedInPortal: true, accountDeletion: 'request', enabledFeatures: ['chat'] }).action, 'skip');
  assert.equal(planConfig('okr', undefined).action, 'warn');
});
