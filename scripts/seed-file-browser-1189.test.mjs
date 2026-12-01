import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  FOLDER_ADD_INSERTS, NEXT_SIBLING, PARENT_NAME, REPOINTS, ROOT_ROLES, ROW_LABELS, ROWS, SECTION_TYPE_ITEM,
  collectTenants, otherRetiredParents, parseArgs, planCategory, planInsertAfter, planParent, planRepoint, planRetire, planRootRole, planRow, rowTenants, uncoveredChildren,
} from './seed-file-browser-1189.logic.mjs';

const DOCS = ['document-all', 'folder-all', 'templates', 'esign'];
const P = (id, tenants, menuItems, extra = {}) => ({ id, name: PARENT_NAME, tenants, menuItems, isArchived: false, ...extra });
const PARENTS = [
  P('docs-menu', ['okr', 'la21staefa'], DOCS),
  P('docs-menu_scs', ['scs'], ['stuerbord', 'document-all', 'folder-all'], { forkedFrom: 'docs-menu' }),
  P('docs-menu_elab', ['elab'], ['templates', 'esign'], { forkedFrom: 'docs-menu' }),
];
const ALL = ['elab', 'la21staefa', 'okr', 'scs'];
const row = (name) => ROWS.find((r) => r.name === name);
const ROOT = row('document-root');

const catalogue = readFileSync(new URL('../libs/tenant/util/src/lib/feature-blocks.ts', import.meta.url), 'utf8');

test('every row equals its catalogue line', () => {
  for (const r of ROWS) {
    const re = new RegExp(`\\{ key: '${r.name}',\\s+name: '${r.name}',\\s+url: '([^']*)',\\s+action: '([^']*)',\\s+roleNeeded: '([^']*)',\\s+icon: '([^']*)',\\s+label: '([^']*)'`, 'g');
    const hits = [...catalogue.matchAll(re)];
    assert.equal(hits.length, 1, r.name);
    const [m] = hits;
    assert.deepEqual({ url: m[1], action: m[2], roleNeeded: m[3], icon: m[4], label: m[5] }, r.spec, r.name);
  }
  // `document-all` (NEXT_SIBLING) left the catalogue in phase 4; the live submenus still list it until the retire
  assert.equal(catalogue.includes(`key: '${NEXT_SIBLING}'`), false);
});

test('c-files lists the catalogue children in catalogue order, its new child is written first', () => {
  const block = catalogue.slice(catalogue.indexOf("{ key: 'c-files'"));
  const end = block.indexOf('] },');
  const names = [...block.slice(0, end).matchAll(/\{ key: '([\w-]+)'/g)].map((m) => m[1]).slice(1);
  assert.deepEqual(row('c-files').children, names);
  assert.ok(ROWS.indexOf(row('files-view-edit')) < ROWS.indexOf(row('c-files')));
  assert.deepEqual(ROW_LABELS, ['@item.files-view-edit', '@item.document-root']);
});

test('the tenants are the union of all live submenus, forks included, archived ones not', () => {
  assert.deepEqual(collectTenants(PARENTS), ALL);
  assert.deepEqual(collectTenants([...PARENTS, P('old', ['gone'], [], { isArchived: true }), P('x', undefined, undefined)]), ALL);
});

test('row: create (with its children), extend, skip', () => {
  const create = planRow(row('c-files'), [], ALL);
  assert.equal(create.action, 'create');
  assert.deepEqual(create.doc.tenants, ALL);
  assert.deepEqual(create.doc.menuItems, row('c-files').children);
  assert.notEqual(create.doc.menuItems, row('c-files').children);
  assert.deepEqual(planRow(ROOT, [], ALL).doc.menuItems, []);
  const extend = planRow(ROOT, [{ id: ROOT.name, name: ROOT.name, tenants: ['kwa', 'okr'] }], ALL);
  assert.equal(extend.action, 'extend');
  assert.deepEqual(extend.missing, ['elab', 'la21staefa', 'scs']);
  assert.equal(planRow(ROOT, [{ id: ROOT.name, tenants: ALL }], ALL).action, 'skip');
});

test('row: archived, fork, duplicate and no submenu warn and cover nobody new', () => {
  for (const existing of [[{ id: ROOT.name, tenants: ALL, isArchived: true }], [{ id: ROOT.name, tenants: ALL }, { id: 'x', tenants: ['scs'] }]]) {
    const p = planRow(ROOT, existing, ALL);
    assert.equal(p.action, 'warn');
    assert.deepEqual(p.tenants, []);
  }
  const fork = planRow(ROOT, [{ id: 'document-root_scs', tenants: ['scs'] }], ALL);
  assert.equal(fork.action, 'warn');
  assert.equal(planRow(ROOT, [], []).action, 'warn');
});

test('children: reports the tenants a shared child leaves uncovered', () => {
  const docs = {
    'files-add': [{ tenants: ALL }],
    'filter-toggle': [{ tenants: ['scs'], isArchived: true }, { tenants: ['okr', 'elab'] }],
  };
  assert.deepEqual(uncoveredChildren(docs, ALL), { 'filter-toggle': ['la21staefa', 'scs'] });
});

test('submenu: inserted before document-all, first without it, other entries keep their order', () => {
  const want = [
    [ROOT.name, ...DOCS],
    ['stuerbord', ROOT.name, 'document-all', 'folder-all'],
    [ROOT.name, 'templates', 'esign'],
  ];
  PARENTS.forEach((d, i) => {
    const p = planParent(d, ROOT.name, ALL);
    assert.equal(p.action, 'update', d.id);
    assert.deepEqual(p.menuItems, want[i], d.id);
  });
  for (const d of PARENTS) assert.equal(planParent({ ...d, menuItems: planParent(d, ROOT.name, ALL).menuItems }, ROOT.name, ALL).action, 'skip');
});

test('submenu: left alone when archived or when the row does not cover one of its tenants', () => {
  assert.equal(planParent(P('x', ['scs'], DOCS, { isArchived: true }), ROOT.name, ALL).action, 'warn');
  const p = planParent(P('x', ['scs', 'new'], DOCS), ROOT.name, ALL);
  assert.equal(p.action, 'warn');
  assert.match(p.reason, /\[new\]/);
});

test('category: appends the files item once', () => {
  const doc = { id: 'c1', items: [{ name: 'album', icon: 'album' }] };
  const p = planCategory(doc);
  assert.equal(p.action, 'update');
  assert.deepEqual(p.items, [{ name: 'album', icon: 'album' }, SECTION_TYPE_ITEM]);
  assert.equal(planCategory({ ...doc, items: p.items }).action, 'skip');
  assert.equal(planCategory({ ...doc, isArchived: true }).action, 'warn');
});

const ALL_PARTS = ['files-view-edit', 'c-files', 'document-root', 'section_type', 'folder-add', 'retire-old-rows', 'root-role', 'elab-root-row'];

test('args: dry run by default, --apply explicit', () => {
  assert.deepEqual(parseArgs([]), { apply: false, only: ALL_PARTS });
  assert.deepEqual(parseArgs(['--apply']), { apply: true, only: ALL_PARTS });
  assert.deepEqual(parseArgs(['--apply', '--allow-unreleased-labels']), { apply: true, only: ALL_PARTS });
  assert.ok(parseArgs(['--apply', '--dry-run']).error);
  assert.ok(parseArgs(['--aply']).error);
});

test('args: --only narrows the parts, a context menu needs its new child', () => {
  assert.deepEqual(parseArgs(['--only', 'files-view-edit,c-files', '--apply']), { apply: true, only: ['files-view-edit', 'c-files'] });
  assert.deepEqual(parseArgs(['--only', 'section_type']), { apply: false, only: ['section_type'] });
  assert.match(parseArgs(['--only', 'c-files']).error, /needs files-view-edit/);
  assert.ok(parseArgs(['--only', 'nope']).error);
  assert.ok(parseArgs(['--only']).error);
});

test('folder-add: follows files-add in c-documents and c-files, as in the catalogue', () => {
  for (const { parent, child, after } of FOLDER_ADD_INSERTS) {
    const block = catalogue.slice(catalogue.indexOf(`{ key: '${parent}'`));
    const names = [...block.slice(0, block.indexOf('] },')).matchAll(/\{ key: '([\w-]+)'/g)].map((m) => m[1]);
    assert.equal(names[names.indexOf(after) + 1], child, parent);
  }
  const c = { id: 'c-documents', tenants: ['scs', 'okr'], menuItems: ['editmode-toggle', 'files-add', 'document-export-raw'] };
  assert.deepEqual(planInsertAfter(c, 'folder-add', 'files-add', ALL).menuItems, ['editmode-toggle', 'files-add', 'folder-add', 'document-export-raw']);
  assert.deepEqual(planInsertAfter({ ...c, menuItems: ['x'] }, 'folder-add', 'files-add', ALL).menuItems, ['x', 'folder-add']);
  assert.equal(planInsertAfter({ ...c, menuItems: ['folder-add'] }, 'folder-add', 'files-add', ALL).action, 'skip');
  assert.equal(planInsertAfter({ ...c, tenants: ['new'] }, 'folder-add', 'files-add', ALL).action, 'warn');
  assert.deepEqual(rowTenants([{ tenants: ['b'] }, { tenants: ['a', 'b'] }, { tenants: ['z'], isArchived: true }]), ['a', 'b']);
});

test('retire: only from a submenu that lists document-root, others reported', () => {
  const live = P('docs-menu', ALL, ['document-root', 'document-all', 'folder-all', 'templates', 'esign']);
  assert.deepEqual(planRetire(live).menuItems, ['document-root', 'templates', 'esign']);
  const noRoot = P('docs-menu', ALL, ['document-all', 'folder-all', 'templates']);
  assert.equal(planRetire(noRoot).action, 'warn');
  assert.deepEqual(planRetire(noRoot, true).menuItems, ['templates']);
  assert.equal(planRetire(P('x', ALL, ['templates'])).action, 'skip');
  const others = otherRetiredParents([live, { id: 'main_elab', name: 'main_elab', tenants: ['elab'], menuItems: ['login', 'document-all'] },
    { id: 'cms', name: 'cms', tenants: ['scs'], menuItems: ['document-all'], isArchived: true }]);
  assert.deepEqual(others, [{ id: 'main_elab', row: 'document-all', tenants: ['elab'] }]);
  assert.match(parseArgs(['--only', 'retire-old-rows']).only.join(), /retire-old-rows/);
});

test('root-role: set when absent, never overwrite another choice', () => {
  assert.deepEqual(ROOT_ROLES, { elab: 'registered' });
  assert.deepEqual(planRootRole('elab', {}, 'registered').set, { documentRootRole: 'registered' });
  assert.equal(planRootRole('elab', { documentRootRole: 'registered' }, 'registered').action, 'skip');
  assert.equal(planRootRole('elab', { documentRootRole: 'contentAdmin' }, 'registered').action, 'warn');
  assert.equal(planRootRole('elab', undefined, 'registered').action, 'warn');
});

test('elab-root-row: repoints only the old url, to the root the catalogue row uses', () => {
  const [r] = REPOINTS;
  const root = ROWS.find((x) => x.name === 'document-root').spec.url;
  assert.equal(r.to, root);
  assert.deepEqual(planRepoint({ url: r.from }, r).set, { url: root });
  assert.equal(planRepoint({ url: root }, r).action, 'skip');
  assert.equal(planRepoint({ url: '/other' }, r).action, 'warn');
  assert.equal(planRepoint(undefined, r).action, 'warn');
  assert.equal(planRepoint({ url: r.from, isArchived: true }, r).action, 'warn');
});
