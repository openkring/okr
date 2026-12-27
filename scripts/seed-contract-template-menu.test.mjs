import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { BLOCK_ID, PARENT_NAME, ROW_NAME, ROW_SPEC, collectTenants, parseArgs, planParent, planRow } from './seed-contract-template-menu.logic.mjs';

const SHARED = ['contract-add', 'contract-reload'];
const P = (id, tenants, menuItems, extra = {}) => ({ id, name: PARENT_NAME, tenants, menuItems, isArchived: false, ...extra });
const PARENTS = [
  P('c-contracts', ['okr', 'scs', 'elab'], SHARED),
  P('c-contracts_bkg', ['bkg'], ['contract-reload', 'divider', 'contract-add'], { forkedFrom: 'c-contracts' }),
  P('c-contracts_kwa', ['kwa'], SHARED, { forkedFrom: 'c-contracts' }),
];
/** elab and kwa have a menu but not the block, p13 has the block but no menu */
const WITH_BLOCK = ['okr', 'scs', 'bkg', 'p13'];
const ALL = ['bkg', 'okr', 'scs'];

test('the row and its place equal the catalogue', () => {
  const catalogue = readFileSync(new URL('../libs/tenant/util/src/lib/feature-blocks.ts', import.meta.url), 'utf8');
  const hits = [...catalogue.matchAll(new RegExp(
    `\\{ key: '${PARENT_NAME}', [^\\n]*children: \\[\\s*\\{ key: '${ROW_NAME}', name: '${ROW_NAME}', url: '([^']*)', action: '([^']*)', roleNeeded: '([^']*)', icon: '([^']*)', label: '([^']*)' \\}`, 'g'))];
  assert.equal(hits.length, 1);
  const [m] = hits;
  assert.deepEqual({ url: m[1], action: m[2], roleNeeded: m[3], icon: m[4], label: m[5] }, ROW_SPEC);
  // the menu belongs to the block that decides who gets the row
  const [owner] = [...catalogue.slice(0, m.index).matchAll(/^(?: {2}| {4})(?:\{ )?id: '([^']+)'/gm)].slice(-1);
  assert.equal(owner[1], BLOCK_ID);
});

test('the tenants have the block and a live menu, a copy of their own included', () => {
  assert.deepEqual(collectTenants(PARENTS, WITH_BLOCK), ALL);
  assert.deepEqual(collectTenants([...PARENTS, P('old', ['p13'], [], { isArchived: true }), P('x', undefined, undefined)], WITH_BLOCK), ALL);
  assert.deepEqual(collectTenants(PARENTS, []), []);
});

test('row: create, extend, skip', () => {
  const create = planRow([], ALL);
  assert.equal(create.action, 'create');
  assert.deepEqual(create.doc, {
    name: ROW_NAME, ...ROW_SPEC, tenants: ALL, menuItems: [], data: [], description: '', tags: '', isArchived: false,
    index: `n:${ROW_NAME} a:call k:${ROW_NAME}`,
  });
  const extend = planRow([{ id: ROW_NAME, tenants: ['kwa', 'bkg'] }], ALL);
  assert.equal(extend.action, 'extend');
  assert.deepEqual(extend.missing, ['okr', 'scs']);
  assert.deepEqual(extend.tenants, ['bkg', 'kwa', 'okr', 'scs']);
  assert.equal(planRow([{ id: ROW_NAME, tenants: ALL }], ALL).action, 'skip');
});

test('row: archived, copy, duplicate and no tenant are left for a decision by hand', () => {
  for (const existing of [[{ id: ROW_NAME, tenants: ALL, isArchived: true }], [{ id: ROW_NAME, tenants: ALL }, { id: 'x', tenants: ['bkg'] }]]) {
    const p = planRow(existing, ALL);
    assert.equal(p.action, 'warn');
    assert.deepEqual(p.tenants, []);
  }
  const fork = planRow([{ id: `${ROW_NAME}_bkg`, tenants: ['bkg'] }], ALL);
  assert.equal(fork.action, 'warn');
  assert.deepEqual(fork.tenants, ['bkg']);
  assert.equal(planRow([], []).action, 'warn');
});

test('menu: the row comes first, the other rows keep their order', () => {
  const [shared, fork] = PARENTS.map((d) => planParent(d, ALL, WITH_BLOCK));
  assert.equal(shared.action, 'update');
  assert.deepEqual(shared.menuItems, [ROW_NAME, ...SHARED]);
  assert.equal(fork.action, 'update');
  assert.deepEqual(fork.menuItems, [ROW_NAME, 'contract-reload', 'divider', 'contract-add']);
  assert.deepEqual(planParent(P('x', ['okr'], undefined), ALL, WITH_BLOCK).menuItems, [ROW_NAME]);
});

test('menu: a second run changes nothing, and a row that stands elsewhere stays there', () => {
  for (const d of PARENTS.slice(0, 2)) {
    assert.equal(planParent({ ...d, menuItems: planParent(d, ALL, WITH_BLOCK).menuItems }, ALL, WITH_BLOCK).action, 'skip', d.id);
  }
  const last = planParent(P('x', ['okr'], [...SHARED, ROW_NAME]), ALL, WITH_BLOCK);
  assert.equal(last.action, 'skip');
  assert.deepEqual(last.menuItems, [...SHARED, ROW_NAME]);
  assert.match(last.reason, /position 3/);
});

test('menu: left alone without the block, when archived, and when the row does not cover a tenant with the block', () => {
  assert.equal(planParent(PARENTS[2], ALL, WITH_BLOCK).action, 'skip');
  assert.equal(planParent(P('x', ['okr'], SHARED, { isArchived: true }), ALL, WITH_BLOCK).action, 'warn');
  const uncovered = planParent(PARENTS[0], ['okr'], WITH_BLOCK);
  assert.equal(uncovered.action, 'warn');
  assert.match(uncovered.reason, /\[scs\]/);
  assert.equal(planParent(PARENTS[0], planRow([{ id: ROW_NAME, isArchived: true }], ALL).tenants, WITH_BLOCK).action, 'warn');
});

test('args: dry run by default, --apply explicit', () => {
  assert.deepEqual(parseArgs([]), { apply: false });
  assert.deepEqual(parseArgs(['--dry-run']), { apply: false });
  assert.deepEqual(parseArgs(['--apply']), { apply: true });
  assert.deepEqual(parseArgs(['--apply', '--allow-unreleased-labels']), { apply: true });
  assert.ok(parseArgs(['--apply', '--dry-run']).error);
  assert.ok(parseArgs(['--aply']).error);
});
