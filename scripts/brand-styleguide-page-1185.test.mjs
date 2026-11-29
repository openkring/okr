import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  APPLY_ORDER, BASE_PAGE_ID, BASE_SECTION_ID, BASE_SENTENCE, ROW_ID, STYLEGUIDE_TENANTS, USAGE, applyInMemory, buildArticle,
  forkPageId, parseArgs, planAll, planBasePage, planMenu, planStyleguidePage, sectionIds,
} from './brand-styleguide-page-1185.logic.mjs';
import { matchesExpect } from './cms-menu-1185.logic.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'scripts/brand-styleguide-data');
const readData = (tid) => JSON.parse(readFileSync(path.join(DATA_DIR, `${tid}.json`), 'utf8'));

const DATA = {
  logo: { images: [{ label: 'Master', url: 'https://bkaiser.imgix.net/tenant/t1/logo/logo-master.png' }] },
  colors: [{ name: 'Grün', hex: '#009D53', use: 'Primär <Buttons> & Links' }],
  fonts: [{ role: 'Fliesstext', family: 'Inter', weights: '400 / 700' }, { role: 'App', family: 'Systemschrift' }],
  rules: { do: ['Mit Schutzraum.'], dont: ['Nicht verzerren.'], clearSpace: 'Rundum ein Viertel frei.' },
};
const EMPTY = { pages: new Map(), sections: new Map() };
const byId = (docs) => new Map(docs.map((d) => [d.id, d]));
const row = (tenants, extra = {}) => ({ id: ROW_ID, name: 'brand-styleguide', action: 'navigate', url: '/public/brand-styleguide/c-contentpage', label: '@item.brand-styleguide', tenants, isArchived: false, ...extra });
const browse = (tid, extra = {}) => ({ id: `brand-styleguide_${tid}`, name: 'brand-styleguide', action: 'browse', url: `https://${tid}.example/assets/brand-styleguide.html`, tenants: [tid], isArchived: false, ...extra });

// ── data files ──

test('one data file per tenant with a styleguide today, each with the four parts', () => {
  const files = readdirSync(DATA_DIR).filter((f) => f.endsWith('.json')).map((f) => f.replace('.json', '')).sort();
  assert.deepEqual(files, [...STYLEGUIDE_TENANTS].sort());
  for (const tid of files) {
    const d = readData(tid);
    assert.ok(d.logo.images.length > 0, `${tid}: logo images`);
    for (const img of d.logo.images) {
      assert.match(img.url, new RegExp(`^https://bkaiser\\.imgix\\.net/tenant/${tid}/logo/[^?]+$`), `${tid}: ${img.url}`);
      assert.ok(img.label, `${tid}: image label`);
    }
    assert.ok(d.colors.length > 0 && d.colors.every((c) => c.name && c.hex), `${tid}: colours`);
    assert.ok(d.fonts.length > 0 && d.fonts.every((f) => f.role && f.family), `${tid}: fonts`);
    assert.ok(d.rules.do.length + d.rules.dont.length > 0, `${tid}: rules`);
    assert.doesNotMatch(JSON.stringify(d), /&[a-z]+;|<[a-z]/i, `${tid}: no html left in the data`);
  }
});

// ── args ──

test('parseArgs: dry run by default, --apply needs --released, unknown flags refused', () => {
  assert.deepEqual(parseArgs([]), { apply: false });
  assert.deepEqual(parseArgs(['--dry-run']), { apply: false });
  assert.deepEqual(parseArgs(['--apply', '--released']), { apply: true });
  assert.throws(() => parseArgs(['--apply']), /--released/);
  assert.throws(() => parseArgs(['--apply', '--dry-run', '--released']), (e) => e.message === USAGE);
  assert.throws(() => parseArgs(['--force']), (e) => e.message === USAGE);
});

// ── sections ──

test('buildArticle: a block article with the base section fields', () => {
  const doc = buildArticle({ tenants: ['t1'], title: 'Farben', state: 'draft', blocks: [{ id: 'b1', type: 'text', html: '<p>x</p>' }], date: '20261129' });
  for (const k of ['type', 'state', 'name', 'title', 'subTitle', 'index', 'color', 'colSize', 'roleNeeded', 'isArchived', 'content', 'notes', 'tags', 'tenants', 'properties']) {
    assert.ok(k in doc, `field ${k}`);
  }
  assert.equal(doc.type, 'article');
  assert.equal(doc.roleNeeded, 'public');
  assert.equal(doc.okey, undefined);
  assert.deepEqual(doc.properties.images, []);
  assert.deepEqual(doc.properties.blocks, [{ id: 'b1', type: 'text', html: '<p>x</p>' }]);
  assert.equal(doc.properties.datePublished, '20261129');
  assert.match(doc.index, /^n:.* t:article tt:farben st:$/);
});

test('planStyleguidePage: four draft articles (Logo, Farben, Schrift, Regeln) and the public fork page listing them', () => {
  const p = planStyleguidePage('t1', DATA, EMPTY, '20261129');
  assert.equal(p.write, 'create');
  assert.equal(p.id, 'brand-styleguide_t1');
  const created = p.writes.map((w) => ({ col: w.col, id: w.id, doc: w.create }));
  const page = created.find((c) => c.col === 'pages');
  assert.equal(page.id, forkPageId('t1'));
  assert.deepEqual(page.doc.tenants, ['t1']);
  assert.equal(page.doc.isPrivate, false);
  assert.equal(page.doc.type, 'content');
  assert.deepEqual(page.doc.sections, sectionIds('t1'));
  const sections = created.filter((c) => c.col === 'sections');
  assert.deepEqual(sections.map((s) => s.id), sectionIds('t1'));
  assert.deepEqual(sections.map((s) => s.doc.title), ['Logo', 'Farben', 'Schrift', 'Regeln']);
  for (const s of sections) {
    assert.equal(s.doc.type, 'article');
    assert.equal(s.doc.state, 'draft');
    assert.deepEqual(s.doc.tenants, ['t1']);
  }
  // sections are written before the page that lists them
  assert.ok(p.writes.findIndex((w) => w.col === 'pages') > p.writes.findIndex((w) => w.col === 'sections'));
});

test('planStyleguidePage: logo as a gallery block, colours/fonts as lists, rules with do, don\'t and clear space; text escaped', () => {
  const [logo, colors, fonts, rules] = planStyleguidePage('t1', DATA, EMPTY, '20261129').writes.filter((w) => w.col === 'sections').map((w) => w.create);
  const [gallery] = logo.properties.blocks;
  assert.equal(gallery.type, 'gallery');
  assert.deepEqual(gallery.images.map((i) => [i.url, i.label, i.altText]), [['https://bkaiser.imgix.net/tenant/t1/logo/logo-master.png', 'Master', 'Master']]);
  const html = (s) => s.properties.blocks.map((b) => b.html).join('');
  assert.match(html(colors), /<li><strong>Grün<\/strong> — #009D53 — Primär &lt;Buttons&gt; &amp; Links<\/li>/);
  assert.match(html(fonts), /<li><strong>Fliesstext<\/strong> — Inter — 400 \/ 700<\/li>/);
  assert.match(html(fonts), /<li><strong>App<\/strong> — Systemschrift<\/li>/);
  assert.match(html(rules), /Mit Schutzraum\./);
  assert.match(html(rules), /Nicht verzerren\./);
  assert.match(html(rules), /Rundum ein Viertel frei\./);
});

test('planStyleguidePage: a part the file does not state is left out', () => {
  const d = { ...DATA, rules: { do: ['Nur gut.'], dont: [] } };
  const rules = planStyleguidePage('t1', d, EMPTY, '20261129').writes.find((w) => w.id === sectionIds('t1')[3]).create;
  const h = rules.properties.blocks.map((b) => b.html).join('');
  assert.match(h, /Nur gut\./);
  assert.match(h, /<strong>Gut<\/strong>/);
  assert.doesNotMatch(h, /Schlecht|Schutzraum/);
});

test('planStyleguidePage: a tenant without a data file is skipped with WARN', () => {
  const p = planStyleguidePage('t9', undefined, EMPTY, '20261129');
  assert.equal(p.write, 'warn');
  assert.match(p.reason, /no data file/);
  assert.equal(p.writes, undefined);
});

test('planStyleguidePage: existing docs are never overwritten; only missing ones are created', () => {
  const first = planStyleguidePage('t1', DATA, EMPTY, '20261129');
  const after = applyInMemory(EMPTY, { pages: [first] });
  const again = planStyleguidePage('t1', DATA, after, '20261129');
  assert.equal(again.write, 'skip');
  assert.equal(again.writes, undefined);
  // the page exists, one section was deleted by hand: recreate that one only
  after.sections.delete(sectionIds('t1')[2]);
  const partial = planStyleguidePage('t1', DATA, after, '20261129');
  assert.equal(partial.write, 'create');
  assert.deepEqual(partial.writes.map((w) => `${w.col}/${w.id}`), [`sections/${sectionIds('t1')[2]}`]);
});

test('planStyleguidePage: an existing page that does not list the sections is noted, not changed', () => {
  const pages = new Map([[forkPageId('t1'), { id: forkPageId('t1'), tenants: ['t1'], sections: ['own'] }]]);
  const sections = new Map(sectionIds('t1').map((id) => [id, { id }]));
  const p = planStyleguidePage('t1', DATA, { pages, sections }, '20261129');
  assert.equal(p.write, 'skip');
  assert.match(p.notes.join(' '), /does not list/);
});

// ── base page ──

test('planBasePage: the system page with ONE published article carrying the fallback sentence', () => {
  const p = planBasePage(EMPTY, '20261129');
  assert.equal(p.write, 'create');
  const page = p.writes.find((w) => w.col === 'pages');
  const section = p.writes.find((w) => w.col === 'sections');
  assert.equal(page.id, BASE_PAGE_ID);
  assert.deepEqual(page.create.tenants, ['system']);
  assert.equal(page.create.isPrivate, false);
  assert.equal(page.create.type, 'content');
  assert.deepEqual(page.create.sections, [BASE_SECTION_ID]);
  assert.equal(section.id, BASE_SECTION_ID);
  assert.deepEqual(section.create.tenants, ['system']);
  assert.equal(section.create.state, 'published');
  assert.equal(section.create.roleNeeded, 'public');
  assert.equal(BASE_SENTENCE, 'Für deine Organisation gibt es noch keinen Styleguide. Ein Content-Admin kann ihn hier anlegen.');
  assert.match(section.create.properties.blocks[0].html, new RegExp(BASE_SENTENCE.replace('.', '\\.')));
  const again = planBasePage(applyInMemory(EMPTY, { pages: [p] }), '20261129');
  assert.equal(again.write, 'skip');
});

// ── menu: archive + extend in one transaction ──

test('planMenu: archive the browse doc and extend the row, in ONE plan; expects chained per tenant', () => {
  const docs = [row(['elab']), browse('t1'), browse('t2')];
  const plans = planMenu(docs, ['t1', 't2']);
  assert.equal(plans.length, 2);
  const [a, b] = plans;
  assert.equal(a.write, 'update');
  assert.deepEqual(a.writes.map((w) => w.id), ['brand-styleguide_t1', ROW_ID]);
  assert.deepEqual(a.writes[0].set, { isArchived: true });
  assert.deepEqual(a.writes[1].set, { tenants: ['elab', 't1'] });
  assert.deepEqual(a.writes[1].expect, { tenants: ['elab'], isArchived: false });
  // the second tenant expects the row as the first plan leaves it
  assert.deepEqual(b.writes[1].expect, { tenants: ['elab', 't1'], isArchived: false });
  assert.deepEqual(b.writes[1].set, { tenants: ['elab', 't1', 't2'] });
  assert.ok(matchesExpect(browse('t1'), a.writes[0].expect));
  assert.ok(!matchesExpect(browse('t1', { isArchived: true }), a.writes[0].expect));
});

test('planMenu: a tenant already on the row only gets its browse doc archived', () => {
  const [p] = planMenu([row(['t1']), browse('t1')], ['t1']);
  assert.deepEqual(p.writes.map((w) => w.id), ['brand-styleguide_t1']);
});

test('planMenu: missing (or archived) brand-styleguide row → WARN, no archive', () => {
  for (const docs of [[browse('t1')], [row(['elab'], { isArchived: true }), browse('t1')]]) {
    const [p] = planMenu(docs, ['t1']);
    assert.equal(p.write, 'warn');
    assert.match(p.reason, /run cms-menu-1185\.mjs first/);
    assert.equal(p.writes, undefined);
  }
});

test('planMenu: a tenant without a styleguide page plan keeps its browse doc; archived browse docs are skipped', () => {
  const plans = planMenu([row([]), browse('t1'), browse('t2', { isArchived: true })], []);
  const byDoc = Object.fromEntries(plans.map((p) => [p.id, p]));
  assert.equal(byDoc['brand-styleguide_t1'].write, 'warn');
  assert.match(byDoc['brand-styleguide_t1'].reason, /no styleguide page/);
  assert.equal(byDoc['brand-styleguide_t2'].write, 'skip');
});

// ── whole run + idempotency ──

test('planAll: second pass over the result is all SKIP', () => {
  const dataByTenant = new Map([['t1', DATA], ['t2', DATA]]);
  const menuDocs = [row(['elab']), browse('t1'), browse('t2'), browse('t3')];
  const state = { pages: new Map(), sections: new Map(), menuDocs };
  const plan = planAll({ ...state, tenants: ['t1', 't2', 't3'], dataByTenant, date: '20261129' });
  assert.deepEqual(APPLY_ORDER, ['pages', 'menu']);
  assert.deepEqual(plan.pages.map((p) => [p.id, p.write]), [[BASE_PAGE_ID, 'create'], ['brand-styleguide_t1', 'create'], ['brand-styleguide_t2', 'create'], ['brand-styleguide_t3', 'warn']]);
  assert.deepEqual(plan.menu.map((p) => [p.id, p.write]), [['brand-styleguide_t1', 'update'], ['brand-styleguide_t2', 'update'], ['brand-styleguide_t3', 'warn']]);
  const after = applyInMemory(state, plan);
  assert.deepEqual(byId(after.menuDocs).get(ROW_ID).tenants, ['elab', 't1', 't2']);
  assert.equal(byId(after.menuDocs).get('brand-styleguide_t1').isArchived, true);
  const again = planAll({ ...after, tenants: ['t1', 't2', 't3'], dataByTenant, date: '20261130' });
  const writes = [...again.pages, ...again.menu].filter((p) => !['skip', 'warn'].includes(p.write));
  assert.deepEqual(writes, []);
  assert.ok([...again.pages, ...again.menu].filter((p) => p.id !== 'brand-styleguide_t3').every((p) => p.write === 'skip'));
});

test('planAll with the real data files: nine forks, 36 draft articles', () => {
  const dataByTenant = new Map(STYLEGUIDE_TENANTS.map((t) => [t, readData(t)]));
  const plan = planAll({ pages: new Map(), sections: new Map(), menuDocs: [row(['elab'])], tenants: [...STYLEGUIDE_TENANTS, 'elab'], dataByTenant, date: '20261129' });
  const forks = plan.pages.filter((p) => p.id !== BASE_PAGE_ID && p.write === 'create');
  assert.equal(forks.length, 9);
  const drafts = forks.flatMap((p) => p.writes.filter((w) => w.col === 'sections').map((w) => w.create));
  assert.equal(drafts.length, 36);
  assert.ok(drafts.every((s) => s.state === 'draft' && s.type === 'article'));
  assert.equal(plan.pages.find((p) => p.id === 'brand-styleguide_elab'), undefined, 'elab sees the base page; no data file expected');
});
