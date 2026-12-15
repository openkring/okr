import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJiti } from 'jiti';

import {
  APPLY_ORDER, ARCHIVE, LEAVING, RELEASE_FIRST, ROW_OWNERS, TARGET, USAGE, applyInMemory, collectTenants, matchesExpect, parseArgs,
  planAll, planArchive, planCmsMenu, planForkMerge, planRootInsert, planRow, tenantTable,
} from './cms-menu-1185.logic.mjs';

// ---- the catalogue, loaded the way check-feature-catalogue.mjs loads it ----
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { interopDefault: true });
const { FEATURE_BLOCKS, CMS_MENU_ORDER } = await jiti.import(path.join(ROOT, 'libs/tenant/util/src/lib/feature-blocks.ts'));
const { effectiveFeatures } = await jiti.import(path.join(ROOT, 'libs/tenant/util/src/lib/feature-rollout.util.ts'));

/** name → the children every block declares under it (catalogue order), and name → owning block ids. */
function walkCatalogue() {
  const children = new Map();
  const owners = new Map();
  const visit = (blockId, specs, parent) => {
    for (const s of specs) {
      if (!owners.has(s.name)) owners.set(s.name, new Set());
      owners.get(s.name).add(blockId);
      if (parent) {
        if (!children.has(parent)) children.set(parent, []);
        if (!children.get(parent).includes(s.name)) children.get(parent).push(s.name);
      }
      if (s.children) visit(blockId, s.children, s.name);
    }
  };
  for (const b of FEATURE_BLOCKS) visit(b.id, b.menu, undefined);
  return { children, owners };
}
const CAT = walkCatalogue();
const SPECS = (() => {
  const out = {};
  const visit = (specs) => specs.forEach((s) => { out[s.name] ??= s; if (s.children) visit(s.children); });
  FEATURE_BLOCKS.forEach((b) => visit(b.menu));
  return out;
})();

// ---- live fixtures (read 2026-11-29, spec §2.1) ----
const M = (id, tenants, menuItems, extra = {}) => ({
  id, name: 'cms-menu', tenants, menuItems, isArchived: false, url: '', action: 'sub', roleNeeded: 'contentAdmin',
  icon: 'news', label: '@main.cms.title', description: '', tags: '', data: [], index: `n:cms-menu a:sub k:${id}`, ...extra,
});
const FK = { forkedFrom: 'cms-menu' };
const LIVE_CMS = [
  M('cms-menu', ['okr', 'bka', 'sc7'], ['cms-graph', 'menu-all', 'page-all', 'section-all', 'document-all', 'folder-all', 'location-all', 'test-sections', 'category-all', 'icon-all', 'tag-all', 'templates', 'forms-all', 'esign', 'brand-styleguide', 'learning-rooms']),
  M('cms-menu_bkg', ['bkg'], ['cms-graph', 'menu-all', 'page-all', 'section-all', 'document-all', 'folder-all', 'location-all', 'test-sections', 'category-all', 'icon-all', 'tag-all', 'templates', 'forms-all', 'esign', 'brand-styleguide', 'alias-spaces', 'alias-all', 'learning-rooms'], FK),
  M('cms-menu_elab', ['elab'], ['cms-graph', 'menu-all', 'page-all', 'section-all', 'category-all', 'icon-all', 'tag-all'], FK),
  M('cms-menu_kring', ['kring'], ['cms-graph', 'cms-website-sitemap', 'menu-all', 'page-all', 'section-all', 'document-all', 'location-all', 'category-all', 'icon-all', 'tag-all', 'templates', 'forms-all', 'esign', 'brand-styleguide', 'learning-rooms'], FK),
  M('cms-menu_kwa', ['kwa'], ['cms-graph', 'menu-all', 'page-all', 'section-all', 'document-all', 'folder-all', 'location-all', 'category-all', 'icon-all', 'tag-all', 'brand-styleguide', 'alias-all', 'alias-spaces', 'test-sections'], FK),
  M('cms-menu_la21staefa', ['la21staefa'], ['cms-graph', 'cms-website-sitemap', 'menu-all', 'page-all', 'section-all', 'document-all', 'folder-all', 'location-all', 'test-sections', 'category-all', 'icon-all', 'tag-all', 'templates', 'forms-all', 'esign', 'brand-styleguide', 'learning-rooms'], FK),
  // p13's fork carries no forkedFrom (hand-made) — still a fork by id.
  M('cms-menu_p13', ['p13'], ['cms-graph', 'menu-all', 'page-all', 'section-all', 'document-all', 'category-all', 'icon-all', 'tag-all', 'location-all', 'brand-styleguide']),
  M('cms-menu_scs', ['scs'], ['cms-graph', 'cms-website-sitemap', 'menu-all', 'page-all', 'section-all', 'document-all', 'folder-all', 'location-all', 'test-sections', 'category-all', 'icon-all', 'tag-all', 'templates', 'forms-all', 'esign', 'brand-styleguide', 'alias-spaces', 'alias-all', 'learning-rooms'], FK),
];
assert.deepEqual(LIVE_CMS.map((d) => d.menuItems.length), [16, 18, 7, 15, 14, 17, 10, 19], 'row counts of spec §2.1');

// app-config/{tid}.enabledFeatures, read 2026-11-29 (game/tool blocks that own no CMS row trimmed).
const ENABLED = {
  bka: ['calevent', 'subject', 'document', 'task', 'aoc', 'activity', 'instruments', 'auth', 'cms', 'user', 'profile', 'session', 'security', 'i18n', 'avatar', 'category', 'comment', 'geo', 'consent', 'relationship', 'vcard', 'resource', 'mobility', 'finance', 'pdf-template', 'esign', 'meeting', 'alias', 'weather', 'diary', 'games', 'learning', 'energy', 'tracker'],
  bkg: ['aoc', 'auth', 'avatar', 'calevent', 'category', 'chat', 'cms', 'comment', 'consent', 'document', 'forms', 'geo', 'i18n', 'profile', 'relationship', 'resource', 'security', 'session', 'subject', 'task', 'user', 'finance', 'pdf-template', 'esign', 'meeting', 'activity', 'alias', 'tracker'],
  elab: ['calevent', 'subject', 'document', 'task', 'aoc', 'activity', 'auth', 'cms', 'user', 'profile', 'session', 'security', 'i18n', 'avatar', 'category', 'comment', 'geo', 'consent', 'chat', 'alias', 'energy'],
  kring: ['activity', 'aoc', 'auth', 'avatar', 'calevent', 'category', 'chat', 'cms', 'comment', 'consent', 'document', 'esign', 'finance', 'forms', 'geo', 'i18n', 'pdf-template', 'profile', 'relationship', 'security', 'session', 'subject', 'task', 'user', 'vcard', 'learning'],
  kwa: ['aoc', 'document', 'auth', 'avatar', 'category', 'chat', 'cms', 'comment', 'consent', 'geo', 'i18n', 'profile', 'security', 'session', 'user', 'calevent', 'task', 'activity', 'weather', 'alias', 'subject'],
  la21staefa: ['subject', 'document', 'task', 'relationship', 'calevent', 'resource', 'finance', 'pdf-template', 'esign', 'chat', 'forms', 'activity', 'aoc', 'auth', 'cms', 'user', 'profile', 'session', 'security', 'i18n', 'avatar', 'category', 'comment', 'geo', 'consent', 'vcard'],
  okr: ['activity', 'aoc', 'document', 'auth', 'avatar', 'calevent', 'subject', 'task', 'category', 'chat', 'cms', 'comment', 'consent', 'esign', 'finance', 'pdf-template', 'forms', 'geo', 'i18n', 'profile', 'resource', 'security', 'session', 'user', 'vcard', 'alias'],
  p13: ['aoc', 'document', 'auth', 'avatar', 'category', 'chat', 'cms', 'comment', 'consent', 'geo', 'i18n', 'profile', 'security', 'session', 'user', 'calevent', 'subject', 'task', 'activity'],
  sc7: ['calevent', 'aoc', 'activity', 'task', 'auth', 'cms', 'user', 'profile', 'session', 'security', 'i18n', 'avatar', 'category', 'comment', 'geo', 'consent', 'subject', 'relationship', 'vcard', 'resource', 'finance', 'esign', 'pdf-template', 'document', 'meeting', 'chat', 'alias'],
  scs: ['activity', 'aoc', 'document', 'auth', 'avatar', 'calevent', 'subject', 'task', 'category', 'chat', 'cms', 'comment', 'consent', 'esign', 'finance', 'pdf-template', 'forms', 'geo', 'i18n', 'meeting', 'relationship', 'profile', 'resource', 'security', 'session', 'user', 'alias', 'learning', 'course'],
};
const EFF = new Map(Object.entries(ENABLED).map(([t, enabled]) =>
  [t, effectiveFeatures({ catalogue: FEATURE_BLOCKS, rollouts: [], enabled, tenantId: t })]));
const TENANTS = Object.keys(ENABLED).sort();

const ROOT_DOC = (t, menuItems) => ({ id: `main_${t}`, name: `main_${t}`, action: 'main', tenants: [t], menuItems, isArchived: false });
const ROOTS = [
  ROOT_DOC('bka', ['login', 'logout', 'profile', 'calevent-all', 'cms-menu', 'aoc-menu', 'version']),
  ROOT_DOC('bkg', ['home_bkg', 'login', 'cms-menu', 'aoc-menu', 'version']),
  ROOT_DOC('elab', ['login', 'logout', 'document-all', 'cms-menu', 'aoc-menu', 'misc-menu']),
  ROOT_DOC('kring', ['home_kring', 'login', 'finance-menu', 'cms-menu', 'group-my']),
  ROOT_DOC('kwa', ['dashboard', 'subjects-menu', 'cms-menu', 'aoc-menu', 'help']),
  ROOT_DOC('la21staefa', ['dashboard', 'subjects-menu', 'cms-menu', 'calendar-tasks-menu']),
  ROOT_DOC('okr', ['home_okr', 'aoc-menu', 'cms-menu', 'calevent-all']),
  ROOT_DOC('p13', ['dashboard', 'home', 'aoc-menu', 'cms-menu', 'misc-menu']),
  ROOT_DOC('sc7', ['dashboard', 'finance-menu', 'cms-menu', 'tools-menu']),
  ROOT_DOC('scs', ['dashboard', 'misc-menu', 'cms-menu', 'aoc-menu', 'help']),
];
const ROW = (id, name, tenants, extra = {}) => ({ id, name, tenants, menuItems: [], isArchived: false, action: 'navigate', ...extra });
const OTHER = [
  { id: 'c-sections', name: 'c-sections', action: 'context', tenants: [...TENANTS], menuItems: ['section-add', 'section-exportraw'], isArchived: false },
  ROW('test-sections', 'test-sections', ['bka', 'p13', 'scs', 'bkg', 'okr', 'kwa', 'sc7', 'la21staefa'], { url: '/private/wDgtGIqwKiFoZGUChLBW/c-contentpage', label: '@item.test-sections', roleNeeded: 'contentAdmin' }),
  ROW('bg45yhj55cjz4g2vwiv4', 'cms-graph', TENANTS.filter((t) => t !== 'la21staefa')),
  ROW('cms-graph_la21staefa', 'cms-graph', ['la21staefa'], { forkedFrom: 'bg45yhj55cjz4g2vwiv4' }),
  ROW('cms-website-sitemap', 'cms-website-sitemap', ['scs']),
  ROW('cms-website-sitemap_kring', 'cms-website-sitemap', ['kring']),
  ROW('cms-website-sitemap_la21staefa', 'cms-website-sitemap', ['la21staefa'], { forkedFrom: 'cms-website-sitemap' }),
  { id: '6ewlzk46pbv5o4yqqcwr', name: 'c-graphpage', action: 'context', tenants: ['scs', 'kwa', 'bka', 'bkg', 'sc7', 'la21staefa'], menuItems: ['menu-add', 'gp-exportraw', 'gp-exportxml'], isArchived: false },
  // The only other menu listing cms-website-sitemap is archived (read 2026-11-29), so it does not block the archive.
  { id: 'cxr388m8e1e6jakzmgw1', name: 'cms-website', action: 'sub', tenants: ['scs'], menuItems: ['cms-website-sitemap'], isArchived: true },
  ...['bka', 'bkg', 'kring', 'kwa', 'la21staefa', 'okr', 'p13', 'sc7', 'scs'].map((t) =>
    ROW(`brand-styleguide_${t}`, 'brand-styleguide', [t], { action: 'browse', url: `https://${t}.example/assets/brand-styleguide`, label: '@item.brand-styleguide', roleNeeded: 'contentAdmin' })),
  // Existing leaves of the new parents (shared, id = name), covering every tenant.
  ...['page-all', 'section-all', 'menu-all', 'category-all', 'tag-all', 'icon-all', 'location-all', 'menu-add', 'gp-exportraw', 'gp-exportxml']
    .map((n) => ROW(n, n, [...TENANTS], { url: SPECS[n].url, action: SPECS[n].action, label: SPECS[n].label })),
  ROW('forms-all', 'forms-all', ['bkg', 'kring', 'la21staefa', 'okr', 'scs'], { url: SPECS['forms-all'].url, label: SPECS['forms-all'].label }),
  ROW('learning-rooms', 'learning-rooms', ['bka', 'kring', 'scs'], { url: SPECS['learning-rooms'].url, label: SPECS['learning-rooms'].label }),
  // retired from the catalogue in spec 1.189 phase 4 — live docs, so frozen here as they were read
  ROW('document-all', 'document-all', [...TENANTS], { url: '/document/all/c-documents', label: '@main.cms.documents' }),
  ROW('folder-all', 'folder-all', [...TENANTS], { url: '/folder/c-folders', label: '@item.folder-all' }),
  ROW('templates', 'templates', ['bka', 'bkg', 'kring', 'la21staefa', 'okr', 'sc7', 'scs'], { url: SPECS.templates.url, label: SPECS.templates.label }),
  ROW('esign', 'esign', ['bka', 'bkg', 'kring', 'la21staefa', 'okr', 'sc7', 'scs'], { url: SPECS.esign.url, label: SPECS.esign.label }),
];
const LIVE = [...LIVE_CMS, ...ROOTS, ...OTHER];
const run = (docs = LIVE) => planAll({ docs, tenants: TENANTS, effByTenant: EFF, specs: SPECS });
const WRITES = ['create', 'extend', 'update', 'archive'];
const writing = (plan) => Object.values(plan).flat().filter((p) => WRITES.includes(p.write));

// ---- catalogue pins ----
test('TARGET equals the catalogue: cms-menu is CMS_MENU_ORDER, the other parents carry exactly the declared children', () => {
  assert.deepEqual(TARGET['cms-menu'], [...CMS_MENU_ORDER]);
  assert.deepEqual([...TARGET['cms-menu']].sort(), [...CAT.children.get('cms-menu')].sort());
  for (const parent of ['cms-masterdata', 'docs-menu', 'c-sitemap']) {
    assert.deepEqual([...TARGET[parent]].sort(), [...CAT.children.get(parent)].sort(), parent);
  }
  // Order: spec §4.2 / §4.3 for the co-declared parents, catalogue order for the single c-sitemap declaration.
  assert.deepEqual(TARGET['cms-masterdata'], ['category-all', 'tag-all', 'icon-all', 'location-all', 'brand-styleguide']);
  assert.deepEqual(TARGET['docs-menu'], ['document-root', 'templates', 'esign', 'contract-all', 'contract-my']);
  assert.deepEqual(TARGET['c-sitemap'], CAT.children.get('c-sitemap'));
  assert.ok(CAT.children.get('c-sections').includes('test-sections'));
});

test('ROW_OWNERS equals the catalogue owners of every row the migration places', () => {
  const placed = [...new Set([...Object.keys(TARGET), ...Object.values(TARGET).flat(), 'test-sections'])].sort();
  assert.deepEqual(Object.keys(ROW_OWNERS).sort(), placed);
  for (const name of placed) assert.deepEqual([...ROW_OWNERS[name]].sort(), [...CAT.owners.get(name)].sort(), name);
});

test('ARCHIVE is exactly the three retired docs (brand-styleguide browse docs are Task 7, ruling R3); none is catalogued', () => {
  assert.deepEqual(ARCHIVE, ['cms-graph', 'cms-website-sitemap', 'c-graphpage']);
  for (const n of ARCHIVE) assert.equal(CAT.owners.has(n), false, n);
  for (const n of LEAVING) assert.equal(TARGET['cms-menu'].includes(n), false, n);
});

test('APPLY_ORDER: rows, parents, cms-menu, root, c-sections, merge-forks, archive', () => {
  assert.deepEqual(APPLY_ORDER, ['rows', 'parents', 'cms-menu', 'root', 'c-sections', 'merge-forks', 'archive']);
});

// ---- parseArgs ----
test('parseArgs: dry run by default; --apply needs --released and throws the RELEASE_FIRST usage', () => {
  assert.deepEqual(parseArgs([]), { apply: false });
  assert.deepEqual(parseArgs(['--dry-run']), { apply: false });
  assert.deepEqual(parseArgs(['--apply', '--released']), { apply: true });
  assert.deepEqual(parseArgs(['--apply', '--released', '--allow-unreleased-labels']), { apply: true });
  assert.throws(() => parseArgs(['--apply']), (e) => e.message.includes(RELEASE_FIRST) && /--apply needs --released/.test(e.message));
  assert.throws(() => parseArgs(['--apply', '--dry-run', '--released']), (e) => e.message === USAGE);
  assert.throws(() => parseArgs(['--force']), (e) => e.message === USAGE);
  assert.ok(USAGE.includes(RELEASE_FIRST));
});

// ---- planCmsMenu ----
const doc = (id) => LIVE_CMS.find((d) => d.id === id);

test('planCmsMenu: scs (every block) gets the seven target rows in spec order', () => {
  const p = planCmsMenu(doc('cms-menu_scs'));
  assert.equal(p.write, 'update');
  assert.deepEqual(p.menuItems, TARGET['cms-menu']);
  assert.match(p.reason, /remove \[cms-graph, cms-website-sitemap, document-all/);
});

test('planCmsMenu (R9): every doc gets the full target, also p13/elab/kwa without forms and learning — gate 2 hides those', () => {
  for (const d of LIVE_CMS) assert.deepEqual(planCmsMenu(d).menuItems, TARGET['cms-menu'], d.id);
});

test('planCmsMenu: a tenant-authored row (not a target, not a known leaver) is kept after the target rows', () => {
  const p = planCmsMenu(M('cms-menu_x', ['scs'], ['my-own', 'cms-graph', 'page-all']));
  assert.deepEqual(p.menuItems, [...TARGET['cms-menu'], 'my-own']);
  assert.match(p.reason, /keep \[my-own\]/);
});

test('planCmsMenu: archived fork is skipped, archived shared doc warns, malformed menuItems tolerated', () => {
  assert.equal(planCmsMenu({ ...doc('cms-menu_scs'), isArchived: true }).write, 'skip');
  assert.equal(planCmsMenu({ ...doc('cms-menu'), isArchived: true }).write, 'warn');
  assert.deepEqual(planCmsMenu({ id: 'cms-menu_y', name: 'cms-menu', tenants: ['scs'] }).menuItems, TARGET['cms-menu']);
});

test('collectTenants (R9): a listed row covers every tenant of every live parent listing it', () => {
  const docs = [M('a', ['okr', 'bka'], ['forms-all']), M('b', ['p13'], ['forms-all']), M('c', ['scs'], ['forms-all'], { isArchived: true })];
  assert.deepEqual(collectTenants(docs, 'forms-all'), ['bka', 'okr', 'p13']);
});

// ---- planRootInsert ----
test('planRootInsert: docs-menu goes right after cms-menu; skip when present; skip without any document block', () => {
  const p = planRootInsert(ROOTS.find((r) => r.id === 'main_p13'), EFF.get('p13'));
  assert.equal(p.write, 'update');
  assert.deepEqual(p.menuItems, ['dashboard', 'home', 'aoc-menu', 'cms-menu', 'docs-menu', 'misc-menu']);
  assert.equal(planRootInsert({ ...ROOTS[0], menuItems: ['cms-menu', 'docs-menu'] }, EFF.get('bka')).write, 'skip');
  const none = planRootInsert(ROOTS[0], new Set(['cms', 'aoc']));
  assert.equal(none.write, 'skip');
  assert.match(none.reason, /none of \[contracts, document, esign, pdf-template\]/);
  // No cms-menu in the root: appended at the end, and said so.
  const end = planRootInsert({ ...ROOTS[0], menuItems: ['login'] }, EFF.get('bka'));
  assert.deepEqual(end.menuItems, ['login', 'docs-menu']);
  assert.match(end.reason, /no cms-menu/);
});

// ---- planForkMerge ----
test('planForkMerge: merges only forks whose planned menuItems equal the shared doc; others WARN', () => {
  const shared = { ...doc('cms-menu'), menuItems: ['sitemap', 'page-all'] };
  const same = { ...doc('cms-menu_p13'), menuItems: ['sitemap', 'page-all'] };
  const other = { ...doc('cms-menu_scs'), menuItems: ['sitemap', 'page-all', 'forms-all'] };
  const F = { roleNeeded: 'contentAdmin', label: '@main.cms.title', icon: 'news', action: 'sub', url: null };
  const m = planForkMerge(shared, [same, other]);
  assert.equal(m.write, 'update');
  assert.deepEqual(m.tenants, ['okr', 'bka', 'sc7', 'p13']);
  assert.deepEqual(m.lines.map((l) => [l.id, l.write]), [['cms-menu_p13', 'archive'], ['cms-menu_scs', 'warn']]);
  assert.match(m.lines[1].reason, /differs from cms-menu \(\+\[forms-all\]\); stays a fork/);
  // The writes are one transaction: shared tenants + each merged fork archived, both guarded by their menuItems.
  assert.deepEqual(m.writes, [
    { id: 'cms-menu', expect: { menuItems: ['sitemap', 'page-all'], tenants: ['okr', 'bka', 'sc7'], ...F }, set: { tenants: ['okr', 'bka', 'sc7', 'p13'] } },
    { id: 'cms-menu_p13', expect: { menuItems: ['sitemap', 'page-all'], tenants: ['p13'], isArchived: false, ...F }, set: { isArchived: true } },
  ]);
  assert.equal(planForkMerge(shared, [other]).write, 'skip');
  assert.equal(planForkMerge(shared, []).write, 'skip');
});

test('planForkMerge: a fork whose roleNeeded (or another per-tenant field) differs WARNs with the field and stays', () => {
  const shared = { ...doc('cms-menu'), menuItems: ['sitemap'] };
  const fork = { ...doc('cms-menu_p13'), menuItems: ['sitemap'], roleNeeded: 'admin', icon: 'cms' };
  const m = planForkMerge(shared, [fork]);
  assert.equal(m.write, 'skip');
  assert.equal(m.lines[0].write, 'warn');
  assert.equal(m.lines[0].reason, 'differs from cms-menu in roleNeeded "admin" ≠ "contentAdmin", icon "cms" ≠ "news"; stays a fork — merge by hand');
});

test('planForkMerge: url and label \'\' equal a missing field, so the fork merges back; other fields stay strict', () => {
  const shared = { ...doc('cms-menu'), menuItems: ['sitemap'] };
  delete shared.url;
  const fork = { ...doc('cms-menu_p13'), menuItems: ['sitemap'], url: '', label: '' };
  delete shared.label;
  const m = planForkMerge(shared, [fork]);
  assert.equal(m.lines[0].write, 'archive');
  assert.equal(m.writes[0].expect.url, null);
  assert.equal(m.writes[1].expect.label, null);
  assert.equal(matchesExpect({ url: '' }, { url: null }), true);
  assert.equal(matchesExpect({}, { label: '' }), true);
  assert.equal(matchesExpect({ icon: '' }, { icon: null }), false);
});

test('matchesExpect: arrays by order, booleans default false, other fields default null', () => {
  assert.equal(matchesExpect({ menuItems: ['a'], url: '' }, { menuItems: ['a'], isArchived: false, url: '' }), true);
  assert.equal(matchesExpect({ roleNeeded: 'admin' }, { roleNeeded: 'contentAdmin' }), false);
  assert.equal(matchesExpect({}, { icon: null }), true);
});

// ---- planArchive ----
test('planArchive: archive when nothing else lists it; WARN when another live menu does; skip when archived', () => {
  assert.equal(planArchive({ id: '6ewlzk46pbv5o4yqqcwr', name: 'c-graphpage' }, []).write, 'archive');
  const w = planArchive({ id: 'cms-website-sitemap', name: 'cms-website-sitemap' }, [{ id: 'cxr388m8e1e6jakzmgw1', name: 'cms-website' }]);
  assert.equal(w.write, 'warn');
  assert.equal(w.reason, 'cms-website-sitemap still listed by [cxr388m8e1e6jakzmgw1 (cms-website)]; not archived');
  assert.equal(planArchive({ id: 'x', name: 'cms-graph', isArchived: true }, []).write, 'skip');
});

// ---- planRow ----
test('planRow: create a new shared row (id = name) with the catalogue fields', () => {
  const p = planRow([], 'sitemap', ['scs', 'p13'], SPECS.sitemap);
  assert.equal(p.write, 'create');
  assert.equal(p.id, 'sitemap');
  assert.deepEqual(p.doc, {
    name: 'sitemap', url: '/private/sitemap', action: 'navigate', roleNeeded: 'contentAdmin', icon: 'org', label: '@item.sitemap',
    tenants: ['p13', 'scs'], menuItems: [], data: [], description: '', tags: '', isArchived: false, index: 'n:sitemap a:navigate k:sitemap',
  });
});

test('planRow: extend adds only uncovered tenants; a fork covering a tenant is left alone; skip when covered', () => {
  const e = planRow([ROW('test-sections', 'test-sections', ['scs'], { url: SPECS['test-sections'].url, label: '@item.test-sections', roleNeeded: 'contentAdmin' })], 'test-sections', ['kring', 'scs'], SPECS['test-sections']);
  assert.equal(e.write, 'extend');
  assert.deepEqual(e.writes, [{ id: 'test-sections', expect: { tenants: ['scs'] }, set: { tenants: ['kring', 'scs'] } }]);
  const s = planRow([ROW('page-all', 'page-all', ['scs'], { url: SPECS['page-all'].url, action: 'navigate', label: SPECS['page-all'].label })], 'page-all', ['scs'], SPECS['page-all']);
  assert.equal(s.write, 'skip');
});

test('planRow: the brand-styleguide browse forks cover their tenants — noted, not touched; elab gets the new row', () => {
  const bs = OTHER.filter((d) => d.name === 'brand-styleguide');
  const p = planRow(bs, 'brand-styleguide', ['elab', 'scs'], SPECS['brand-styleguide']);
  assert.equal(p.write, 'create');
  assert.deepEqual(p.doc.tenants, ['elab']);
  assert.ok(p.notes.some((n) => /brand-styleguide_scs covers scs with action browse/.test(n)));
});

test('planRow WARN: two live docs cover one tenant; only shared doc is archived', () => {
  const dup = planRow([ROW('a', 'x', ['scs']), ROW('x_scs', 'x', ['scs'])], 'x', ['scs'], SPECS.sitemap);
  assert.ok(dup.notes.some((n) => /2 live docs cover scs/.test(n)));
  const arch = planRow([ROW('sitemap', 'sitemap', ['scs'], { isArchived: true })], 'sitemap', ['scs'], SPECS.sitemap);
  assert.equal(arch.write, 'warn');
  assert.match(arch.reason, /archived/);
});

test('planRow for a parent: menuItems are set on create and corrected on the shared doc', () => {
  const c = planRow([], 'docs-menu', ['p13'], SPECS['docs-menu'], ['document-all', 'folder-all']);
  assert.deepEqual(c.doc.menuItems, ['document-all', 'folder-all']);
  const u = planRow([{ ...c.doc, id: 'docs-menu', menuItems: ['document-all'] }], 'docs-menu', ['p13'], SPECS['docs-menu'], ['document-all', 'folder-all']);
  assert.equal(u.write, 'update');
  assert.deepEqual(u.writes, [{ id: 'docs-menu', expect: { menuItems: ['document-all'] }, set: { menuItems: ['document-all', 'folder-all'] } }]);
});

// ---- the whole plan on live data ----
test('planAll on live data: per-doc cms-menu lists, docs-menu in every root, new parents and rows', () => {
  const plan = run();
  for (const p of plan['cms-menu']) assert.deepEqual(p.menuItems, TARGET['cms-menu'], p.id);
  // every tenant runs `document` (directly or as a dependency) → docs-menu after cms-menu everywhere
  for (const r of plan.root) {
    assert.equal(r.write, 'update', r.id);
    assert.equal(r.menuItems[r.menuItems.indexOf('cms-menu') + 1], 'docs-menu', r.id);
  }
  const parents = Object.fromEntries(plan.parents.map((p) => [p.id, p]));
  assert.deepEqual(parents['docs-menu'].doc.menuItems, TARGET['docs-menu']);
  assert.deepEqual(parents['docs-menu'].doc.tenants, TENANTS);
  assert.deepEqual(parents['cms-masterdata'].doc.menuItems, TARGET['cms-masterdata']);
  assert.deepEqual(parents['cms-masterdata'].doc.tenants, TENANTS);
  assert.deepEqual(parents['c-sitemap'].doc.tenants, TENANTS);
  assert.deepEqual(parents['c-sitemap'].doc.menuItems, TARGET['c-sitemap']);
  const rows = Object.fromEntries(plan.rows.map((p) => [p.id, p]));
  assert.equal(rows.sitemap.write, 'create');
  assert.deepEqual(rows.sitemap.doc.tenants, TENANTS);
  assert.deepEqual(rows['test-sections'].writes[0].set.tenants, TENANTS);
  // R9: every row a parent lists covers every tenant of that parent — okr keeps forms-all, bka keeps learning-rooms,
  // and p13/elab/kwa get a templates doc (gate 2 hides it for them)
  assert.deepEqual(rows['forms-all'].writes[0].set.tenants, TENANTS);
  assert.deepEqual(rows['learning-rooms'].writes[0].set.tenants, TENANTS);
  assert.deepEqual(rows.templates.writes[0].set.tenants, TENANTS);
  assert.deepEqual(rows['document-root'].write, 'create'); // spec 1.189: not in the 2026-11-29 snapshot
  assert.deepEqual(plan['c-sections'].map((p) => [p.id, p.write, p.menuItems]), [['c-sections', 'update', ['section-add', 'section-exportraw', 'test-sections']]]);
});

test('planAll on live data: every fork plans equal to the shared doc and merges back (D1)', () => {
  const plan = run();
  const merge = plan['merge-forks'][0];
  assert.equal(merge.write, 'update');
  assert.deepEqual(merge.tenants, ['okr', 'bka', 'sc7', 'bkg', 'elab', 'kring', 'kwa', 'la21staefa', 'p13', 'scs']);
  assert.deepEqual(plan.mergeLines.map((l) => l.write), Array(7).fill('archive'));
});

test('planAll: a fork with a hand-made extra row keeps it, WARNs with the row named, and stays a fork', () => {
  const docs = LIVE.map((d) => (d.id === 'cms-menu_kwa' ? { ...d, menuItems: [...d.menuItems, 'kwa-wiki'] } : d));
  const plan = run(docs);
  assert.deepEqual(plan['cms-menu'].find((p) => p.id === 'cms-menu_kwa').menuItems, [...TARGET['cms-menu'], 'kwa-wiki']);
  const kwa = plan.mergeLines.find((l) => l.id === 'cms-menu_kwa');
  assert.equal(kwa.write, 'warn');
  assert.match(kwa.reason, /hand-made rows \[kwa-wiki\] kept/);
  assert.equal(plan['merge-forks'][0].tenants.includes('kwa'), false);
});

test('planAll on live data: archive every cms-graph, cms-website-sitemap and c-graphpage doc; a live referrer blocks it', () => {
  const plan = run();
  assert.deepEqual(plan.archive.map((p) => [p.id, p.write]), [
    ['bg45yhj55cjz4g2vwiv4', 'archive'], ['cms-graph_la21staefa', 'archive'],
    ['cms-website-sitemap', 'archive'], ['cms-website-sitemap_kring', 'archive'], ['cms-website-sitemap_la21staefa', 'archive'],
    ['6ewlzk46pbv5o4yqqcwr', 'archive'],
  ]);
  // were cms-website still live, it would keep all three cms-website-sitemap docs alive
  const revived = LIVE.map((d) => (d.id === 'cxr388m8e1e6jakzmgw1' ? { ...d, isArchived: false } : d));
  assert.deepEqual(run(revived).archive.filter((p) => p.write === 'warn').map((p) => p.id),
    ['cms-website-sitemap', 'cms-website-sitemap_kring', 'cms-website-sitemap_la21staefa']);
});

test('planAll: a root whose doc id is not main_<tid> is found by its name, not skipped', () => {
  const docs = LIVE.map((d) => (d.id === 'main_p13' ? { ...d, id: 'zz9legacyroot' } : d));
  const r = run(docs).root.find((p) => p.id === 'zz9legacyroot');
  assert.equal(r.write, 'update');
  assert.equal(r.menuItems[r.menuItems.indexOf('cms-menu') + 1], 'docs-menu');
});

test('a second planning pass over the planned output writes nothing (Review Focus 5)', () => {
  const first = run();
  const after = applyInMemory(LIVE, first);
  const second = run(after);
  assert.deepEqual(writing(second).map((p) => `${p.step} ${p.id} ${p.write}`), []);
  // and a third, for good measure
  assert.deepEqual(writing(run(applyInMemory(after, second))), []);
});

test('tenantTable: one line per tenant, cms-menu doc and rows before → after, docs-menu in the root', () => {
  const first = run();
  const lines = tenantTable(TENANTS, LIVE, applyInMemory(LIVE, first));
  assert.equal(lines.length, TENANTS.length + 2);
  assert.match(lines[0], /^\| Tenant \| Before \| After \| docs-menu in root \|$/);
  const p13 = lines.find((l) => l.startsWith('| p13 '));
  assert.equal(p13, '| p13 | cms-menu_p13 (10) | cms-menu (7): sitemap, page-all, section-all, menu-all, forms-all, learning-rooms, cms-masterdata | yes |');
});
