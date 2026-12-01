import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { NEXT_SIBLING, PARENT_NAME, ROW_NAME, ROW_SPEC, collectTenants, parseArgs, planParent, planRow } from './seed-document-root-menu.logic.mjs';

const DOCS = ['document-all', 'folder-all', 'templates', 'esign'];
const P = (id, tenants, menuItems, extra = {}) => ({ id, name: PARENT_NAME, tenants, menuItems, isArchived: false, ...extra });
const PARENTS = [
  P('docs-menu', ['okr', 'la21staefa'], DOCS),
  P('docs-menu_scs', ['scs'], ['stuerbord', 'document-all', 'folder-all'], { forkedFrom: 'docs-menu' }),
  P('docs-menu_elab', ['elab'], ['templates', 'esign'], { forkedFrom: 'docs-menu' }),
];
const ALL = ['elab', 'la21staefa', 'okr', 'scs'];

test('the row equals the catalogue line and sits before document-all there', () => {
  const catalogue = readFileSync(new URL('../libs/tenant/util/src/lib/feature-blocks.ts', import.meta.url), 'utf8');
  const re = /\{ key: 'document-root',\s+name: 'document-root',\s+url: '([^']*)',\s+action: '([^']*)',\s+roleNeeded: '([^']*)',\s+icon: '([^']*)',\s+label: '([^']*)'/g;
  const hits = [...catalogue.matchAll(re)];
  assert.equal(hits.length, 1);
  const [m] = hits;
  assert.deepEqual({ url: m[1], action: m[2], roleNeeded: m[3], icon: m[4], label: m[5] }, ROW_SPEC);
  assert.ok(catalogue.indexOf(`key: '${ROW_NAME}'`) < catalogue.indexOf(`key: '${NEXT_SIBLING}'`));
});

test('the tenants are the union of all live submenus, forks included, archived ones not', () => {
  assert.deepEqual(collectTenants(PARENTS), ALL);
  assert.deepEqual(collectTenants([...PARENTS, P('old', ['gone'], [], { isArchived: true }), P('x', undefined, undefined)]), ALL);
});

test('row: create, extend, skip', () => {
  const create = planRow([], ALL);
  assert.equal(create.action, 'create');
  assert.deepEqual(create.doc.tenants, ALL);
  assert.equal(create.doc.name, ROW_NAME);
  assert.equal(create.doc.url, ROW_SPEC.url);
  assert.equal(create.doc.isArchived, false);
  const extend = planRow([{ id: ROW_NAME, name: ROW_NAME, tenants: ['kwa', 'okr'] }], ALL);
  assert.equal(extend.action, 'extend');
  assert.deepEqual(extend.missing, ['elab', 'la21staefa', 'scs']);
  assert.deepEqual(extend.tenants, ['elab', 'kwa', 'la21staefa', 'okr', 'scs']);
  assert.equal(planRow([{ id: ROW_NAME, tenants: ALL }], ALL).action, 'skip');
});

test('row: archived, fork, duplicate and no submenu warn and cover nobody new', () => {
  for (const existing of [[{ id: ROW_NAME, tenants: ALL, isArchived: true }], [{ id: ROW_NAME, tenants: ALL }, { id: 'x', tenants: ['scs'] }]]) {
    const p = planRow(existing, ALL);
    assert.equal(p.action, 'warn');
    assert.deepEqual(p.tenants, []);
  }
  const fork = planRow([{ id: 'document-root_scs', tenants: ['scs'] }], ALL);
  assert.equal(fork.action, 'warn');
  assert.deepEqual(fork.tenants, ['scs']);
  assert.equal(planRow([], []).action, 'warn');
});

test('submenu: inserted before document-all, first without it, other entries keep their order', () => {
  const want = [
    [ROW_NAME, ...DOCS],
    ['stuerbord', ROW_NAME, 'document-all', 'folder-all'],
    [ROW_NAME, 'templates', 'esign'],
  ];
  PARENTS.forEach((d, i) => {
    const p = planParent(d, ALL);
    assert.equal(p.action, 'update', d.id);
    assert.deepEqual(p.menuItems, want[i], d.id);
  });
  assert.deepEqual(planParent(P('x', ['scs'], undefined), ALL).menuItems, [ROW_NAME]);
});

test('submenu: never duplicated, idempotent, a row elsewhere stays where it is', () => {
  for (const d of PARENTS) assert.equal(planParent({ ...d, menuItems: planParent(d, ALL).menuItems }, ALL).action, 'skip', d.id);
  const elsewhere = planParent(P('x', ['scs'], ['document-all', ROW_NAME]), ALL);
  assert.equal(elsewhere.action, 'skip');
  assert.deepEqual(elsewhere.menuItems, ['document-all', ROW_NAME]);
});

test('submenu: left alone when archived or when the row does not cover one of its tenants', () => {
  assert.equal(planParent(P('x', ['scs'], DOCS, { isArchived: true }), ALL).action, 'warn');
  const p = planParent(P('x', ['scs', 'new'], DOCS), ALL);
  assert.equal(p.action, 'warn');
  assert.match(p.reason, /\[new\]/);
  for (const d of PARENTS) assert.equal(planParent(d, planRow([{ id: ROW_NAME, isArchived: true }], ALL).tenants).action, 'warn');
});

test('args: dry run by default, --apply explicit', () => {
  assert.deepEqual(parseArgs([]), { apply: false });
  assert.deepEqual(parseArgs(['--dry-run']), { apply: false });
  assert.deepEqual(parseArgs(['--apply']), { apply: true });
  assert.deepEqual(parseArgs(['--apply', '--allow-unreleased-labels']), { apply: true });
  assert.ok(parseArgs(['--apply', '--dry-run']).error);
  assert.ok(parseArgs(['--aply']).error);
});
