import assert from 'node:assert/strict';
import { test } from 'node:test';

import { defaultOnBlockIds, parseArgs, planTenant, summarize } from './enable-default-blocks-1188.logic.mjs';

const block = (id, extra = {}) => ({ id, dependsOn: [], menu: [], ...extra });
const CAT = [block('auth', { core: true }), block('calevent'), block('chat'), block('uhu', { defaultOn: true, dependsOn: ['chat'] })];

test('defaultOnBlockIds: default-on blocks plus their dependencies', () => {
  assert.deepEqual(defaultOnBlockIds(CAT), ['uhu', 'chat']);
});

test('Review Focus 5: a tenant lacking chat gets uhu AND chat, both listed', () => {
  const p = planTenant(CAT, { id: 'scs', enabledFeatures: ['auth', 'calevent'] });
  assert.equal(p.action, 'enable');
  assert.deepEqual(p.add, ['uhu', 'chat']);
  assert.deepEqual(p.enable, ['uhu']);
});

test('a tenant with uhu but without chat only gains chat, via the uhu enable path', () => {
  const p = planTenant(CAT, { id: 'x', enabledFeatures: ['auth', 'uhu'] });
  assert.deepEqual(p.add, ['chat']);
  assert.deepEqual(p.enable, ['uhu']);
});

test('a tenant without the enabledFeatures field (all on) is left untouched', () => {
  for (const t of [{ id: 'old' }, { id: 'old', enabledFeatures: null }]) {
    const p = planTenant(CAT, t);
    assert.equal(p.action, 'skip');
    assert.deepEqual(p.add, []);
    assert.deepEqual(p.enable, []);
  }
});

test('a tenant that already has uhu and chat is skipped; an empty array is not "all on"', () => {
  assert.equal(planTenant(CAT, { id: 'a', enabledFeatures: ['uhu', 'chat'] }).action, 'skip');
  assert.equal(planTenant(CAT, { id: 'b', enabledFeatures: [] }).action, 'enable');
});

test('args: dry run by default', () => {
  assert.equal(parseArgs([]).apply, false);
  assert.equal(parseArgs(['--apply', '--tenant=scs']).apply, true);
  assert.equal(parseArgs(['--tenant=scs']).tenant, 'scs');
  assert.ok(parseArgs(['--x']).error);
});

test('real catalogue: uhu is default-on and brings chat', async () => {
  const { createJiti } = await import('jiti');
  const jiti = createJiti(import.meta.url, { interopDefault: true });
  const { FEATURE_BLOCKS } = await jiti.import(new URL('../libs/tenant/util/src/lib/feature-blocks.ts', import.meta.url).pathname);
  const ids = defaultOnBlockIds(FEATURE_BLOCKS);
  assert.ok(ids.includes('uhu') && ids.includes('chat'));
});

test('summarize: tallies done / failed / skipped and fails the exit code on any failure', () => {
  const ok = summarize([{ id: 'a', status: 'done' }, { id: 'b', status: 'skipped' }]);
  assert.deepEqual([ok.done, ok.failed, ok.skipped, ok.exitCode], [['a'], [], ['b'], 0]);
  const bad = summarize([{ id: 'a', status: 'done' }, { id: 'b', status: 'failed' }, { id: 'c', status: 'done' }]);
  assert.deepEqual(bad.failed, ['b']);
  assert.equal(bad.exitCode, 1);
});
