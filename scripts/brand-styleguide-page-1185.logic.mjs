/**
 * Planning logic of the one-time brand-styleguide seed (spec 1.185 §4.5, §8 step 5–6). Pure: every function takes plain
 * docs and returns plans; `brand-styleguide-page-1185.mjs` reads Firestore and the data files, prints the plans and
 * (with --apply) writes them.
 *
 * A plan is `{ step, id, write, reason, notes?, writes? }`. `write` is 'create' | 'update' (a write) or 'skip' | 'warn'
 * (none). `writes` are compare-and-set operations the runner executes in ONE transaction per plan:
 * `{ col, id, create: doc }` (the doc must not exist) or `{ col, id, expect, set }` (the live doc must still carry
 * `expect` — `matchesExpect` of cms-menu-1185.logic.mjs — else the plan is reported CHANGED and nothing is written).
 * A write with `expect` and no `set` is only checked, never written.
 *
 * Docs it makes:
 * - `pages/brand-styleguide` (`tenants: ['system']`, public) with ONE published article: the sentence a tenant without
 *   its own styleguide sees (ruling R11).
 * - per tenant with a data file `pages/brand-styleguide_<tid>` (`PageService.read` prefers this fork) listing four
 *   DRAFT articles «Logo», «Farben», «Schrift», «Regeln» (ruling R12: articles only — kring's website renders no other
 *   type of the ones the spec named). A content admin reviews and publishes them.
 * - `menuItems`: the tenant's `brand-styleguide_<tid>` browse doc is archived and the tenant joins the catalogued
 *   `brand-styleguide` row, in one transaction (ruling R10) — only once the tenant's fork has a published section
 *   (ruling R14). The row itself is created by cms-menu-1185.mjs.
 */

/** The nine tenants with a static styleguide and a live `brand-styleguide_<tid>` browse doc on 2026-11-29, plus sswm
 * (data file added 2026-12-12, spec 1.222). */
export const STYLEGUIDE_TENANTS = ['bka', 'bkg', 'kring', 'kwa', 'la21staefa', 'okr', 'p13', 'sc7', 'scs', 'sswm'];

export const BASE_PAGE_ID = 'brand-styleguide';
export const BASE_SECTION_ID = 'brand-styleguide-none';
export const ROW_ID = 'brand-styleguide';
export const BASE_SENTENCE = 'Für deine Organisation gibt es noch keinen Styleguide. Ein Content-Admin kann ihn hier anlegen.';
const SYSTEM_TENANT = 'system';
const PARTS = [['logo', 'Logo'], ['colors', 'Farben'], ['fonts', 'Schrift'], ['rules', 'Regeln']];

/** --apply write order: the pages exist before a tenant's menu row points to them. */
export const APPLY_ORDER = ['pages', 'menu'];

export const RELEASE_FIRST =
  'Run --apply only after cms-menu-1185.mjs --apply (it creates the catalogued brand-styleguide row this script extends) and after the release that ships the row\'s label @item.brand-styleguide.';
export const USAGE = `Usage: node scripts/brand-styleguide-page-1185.mjs [--dry-run | --apply --released [--allow-unreleased-labels]]\n${RELEASE_FIRST}`;

/** CLI args → { apply }. Throws the usage on an unknown flag, and --apply without --released. */
export function parseArgs(args) {
  const known = ['--apply', '--dry-run', '--released', '--allow-unreleased-labels'];
  if (args.some((a) => !known.includes(a))) throw new Error(USAGE);
  const apply = args.includes('--apply');
  if (apply && args.includes('--dry-run')) throw new Error(USAGE);
  if (apply && !args.includes('--released')) throw new Error(`--apply needs --released.\n${USAGE}`);
  return { apply };
}

export const forkPageId = (tid) => `${BASE_PAGE_ID}_${tid}`;
/** The four section ids of a tenant's fork, in page order. Full ids: no fork resolution is needed to find them. */
export const sectionIds = (tid) => PARTS.map(([part]) => `brand-styleguide-${part}_${tid}`);

const arr = (v) => (Array.isArray(v) ? v : []);
const live = (d) => d && d.isArchived !== true;
const list = (xs) => `[${xs.join(', ')}]`;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** The search tokens of `buildSearchTokens` (shared-util-core), without the stop-word list: search only. */
const tokens = (s) => [...new Set(String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .split(/[^a-z0-9]+/).filter((t) => t.length > 1))].join(' ');

/**
 * A block article (spec 1.173) with the fields of BASE_SECTION_SHAPE + ARTICLE_CONFIG_SHAPE (createSection('article')),
 * `okey` left out (it is the doc id). `roleNeeded: 'public'`: the page is meant to be seen (spec §4.5).
 */
export function buildArticle({ tenants, title, state, blocks, date, name = `Brand Styleguide: ${title}` }) {
  return {
    type: 'article', state, name, title, subTitle: '',
    index: `n:${name} t:article tt:${tokens(title)} st:`,
    color: 0, colSize: '12', roleNeeded: 'public', isArchived: false,
    content: { htmlContent: '<p></p>', colSize: 3, position: 1 }, // ColorIonic.Primary, ViewPosition.Top
    notes: '', tags: '', tenants,
    properties: { images: [], blocks, datePublished: date },
  };
}

const text = (id, html) => ({ id, type: 'text', html });
const ul = (items) => `<ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;
const dash = (...parts) => parts.filter((p) => p !== undefined && p !== '').join(' — ');

/** The block list of each part; a part the data does not state yields no block (and then no list). */
function partBlocks(part, data) {
  switch (part) {
    case 'logo': {
      const images = arr(data.logo?.images).map((i) => ({ label: i.label, type: 0, url: i.url, actionUrl: '', altText: i.label, overlay: i.label }));
      return images.length ? [{ id: 'logos', type: 'gallery', images, layout: 'grid', imageStyle: { captionPosition: 'bottom' } }] : [];
    }
    case 'colors': {
      const items = arr(data.colors).map((c) => dash(`<strong>${esc(c.name)}</strong>`, esc(c.hex), c.use && esc(c.use)));
      return items.length ? [text('colors', ul(items))] : [];
    }
    case 'fonts': {
      const items = arr(data.fonts).map((f) => dash(`<strong>${esc(f.role)}</strong>`, esc(f.family), f.weights && esc(f.weights), f.use && esc(f.use)));
      return items.length ? [text('fonts', ul(items))] : [];
    }
    case 'rules': {
      const r = data.rules ?? {};
      const html = [
        arr(r.do).length ? `<p><strong>Gut</strong></p>${ul(arr(r.do).map(esc))}` : '',
        arr(r.dont).length ? `<p><strong>Schlecht</strong></p>${ul(arr(r.dont).map(esc))}` : '',
        r.clearSpace ? `<p><strong>Schutzraum</strong></p><p>${esc(r.clearSpace)}</p>` : '',
      ].join('');
      return html ? [text('rules', html)] : [];
    }
    default: return [];
  }
}

/** The create() doc of a page (PageModel fields, `okey` left out). */
function pageDoc({ tenants, sections, state }) {
  const name = BASE_PAGE_ID;
  const title = 'Brand Styleguide';
  return {
    tenants, isArchived: false, name, index: `n:${name} k:${name} tt:${tokens(title)}`, tags: '', title, subTitle: '',
    abstract: '', logoUrl: '', logoAltText: '', bannerUrl: '', bannerAltText: '', meta: [], type: 'content', state,
    notes: '', sections, isPrivate: false, blogType: 'minimal', locationKey: '',
  };
}

/** Writes for the docs that do not exist yet (never an overwrite); the page last, so it never lists a missing section. */
function createMissing(step, pageId, page, sections, state) {
  const notes = [];
  const writes = [];
  for (const [id, doc] of sections) {
    const have = state.sections.get(id);
    if (!have) writes.push({ col: 'sections', id, create: doc });
    else if (!live(have)) notes.push(`sections/${id} exists archived; left alone`);
  }
  const havePage = state.pages.get(pageId);
  if (!havePage) writes.push({ col: 'pages', id: pageId, create: page });
  else {
    if (!live(havePage)) notes.push(`pages/${pageId} exists archived; left alone`);
    const missing = page.sections.filter((s) => !arr(havePage.sections).includes(s));
    if (missing.length) notes.push(`pages/${pageId} exists and does not list ${list(missing)}; left alone`);
  }
  const base = { step, id: pageId, notes };
  if (!writes.length) return { ...base, write: 'skip', reason: 'page and its sections exist' };
  return { ...base, write: 'create', reason: `create ${writes.map((w) => `${w.col}/${w.id}`).join(', ')}`, writes };
}

/** `pages/brand-styleguide` (system) with its one published article (R11). */
export function planBasePage(state, date) {
  const section = buildArticle({
    tenants: [SYSTEM_TENANT], title: 'Brand Styleguide', state: 'published', date, name: 'Brand Styleguide: kein Styleguide',
    blocks: [text('none', `<p>${esc(BASE_SENTENCE)}</p>`)],
  });
  const page = pageDoc({ tenants: [SYSTEM_TENANT], sections: [BASE_SECTION_ID], state: 'published' });
  return createMissing('pages', BASE_PAGE_ID, page, [[BASE_SECTION_ID, section]], state);
}

/** A tenant's fork `pages/brand-styleguide_<tid>` with four draft articles from its data file. */
export function planStyleguidePage(tid, data, state, date) {
  const id = forkPageId(tid);
  if (!data) return { step: 'pages', id, write: 'warn', reason: `no data file scripts/brand-styleguide-data/${tid}.json; skipped (the tenant keeps its browse doc)` };
  const ids = sectionIds(tid);
  const sections = PARTS.map(([part, title], i) => [ids[i], buildArticle({ tenants: [tid], title, state: 'draft', date, blocks: partBlocks(part, data) })]);
  const page = pageDoc({ tenants: [tid], sections: ids, state: 'draft' });
  return createMissing('pages', id, page, sections, state);
}

/**
 * The section ids a page lists as `SectionService.read` resolves them for `tid`: `@TID@` filled in, the tenant's own
 * `<id>_<tid>` preferred over `<id>`. The runner reads both candidates.
 */
export const sectionCandidates = (id, tid) => {
  const key = String(id).replace('@TID@', tid);
  return [`${key}_${tid}`, key];
};

/** Whether the tenant's fork exists and lists at least one live section with `state: 'published'` (ruling R14). */
export function hasPublishedFork(state, tid) {
  const page = state.pages.get(forkPageId(tid));
  if (!live(page)) return false;
  return arr(page.sections).some((id) => {
    const s = sectionCandidates(id, tid).map((k) => state.sections.get(k)).find((d) => d);
    return live(s) && s.state === 'published';
  });
}

export const PUBLISH_FIRST = 'publish the styleguide first, then re-run';

/**
 * R10 + R14: per browse doc (`name: 'brand-styleguide'`, `action: 'browse'`), archive it and add its tenants to the
 * catalogued row `brand-styleguide` — ONE plan, so a tenant is never left with neither row. Planned only once every
 * tenant of the doc has a fork page with a published section (`publishedTenants`); before that the old link stays
 * (SKIP), so nobody is sent to an empty draft page. Each plan expects the row as the previous plan leaves it (the
 * runner applies them in order); when nobody joins, the row is still checked (an expect without `set`, no write).
 * `pageTenants` = tenants whose fork page exists after the pages step; a browse doc of any other tenant is kept (WARN).
 */
export function planMenu(menuDocs, { pageTenants, publishedTenants }) {
  const row = menuDocs.find((d) => d.id === ROW_ID);
  const browse = menuDocs.filter((d) => d.name === ROW_ID && d.action === 'browse' && d.id !== ROW_ID).sort((a, b) => a.id.localeCompare(b.id));
  let rowTenants = arr(row?.tenants);
  return browse.map((d) => {
    const base = { step: 'menu', id: d.id };
    const tenants = arr(d.tenants);
    if (!live(d)) return { ...base, write: 'skip', reason: 'already archived' };
    const noPage = tenants.filter((t) => !pageTenants.includes(t));
    if (noPage.length) return { ...base, write: 'warn', reason: `no styleguide page for ${list(noPage)}; browse doc kept` };
    const unpublished = tenants.filter((t) => !publishedTenants.includes(t));
    if (unpublished.length) {
      return { ...base, write: 'skip', reason: `pages/${unpublished.map(forkPageId).join(', pages/')} has no published section; ${PUBLISH_FIRST}` };
    }
    if (!live(row)) return { ...base, write: 'warn', reason: `no live menuItems/${ROW_ID} row; run cms-menu-1185.mjs first — browse doc kept` };
    const joining = tenants.filter((t) => !rowTenants.includes(t));
    const writes = [{ col: 'menuItems', id: d.id, expect: { isArchived: false, action: 'browse' }, set: { isArchived: true } }];
    const rowExpect = { tenants: rowTenants, isArchived: false };
    if (joining.length) {
      const next = [...rowTenants, ...joining];
      writes.push({ col: 'menuItems', id: ROW_ID, expect: rowExpect, set: { tenants: next } });
      rowTenants = next;
    } else {
      writes.push({ col: 'menuItems', id: ROW_ID, expect: rowExpect }); // checked, not written
    }
    const reason = `archive browse doc${joining.length ? `; ${list(joining)} join menuItems/${ROW_ID}` : `; ${list(tenants)} already on menuItems/${ROW_ID} (row checked)`}`;
    return { ...base, write: 'update', reason, writes };
  });
}

/** Apply the plans' writes to a copy of the state `{ pages: Map, sections: Map, menuDocs: [] }`. */
export function applyInMemory(state, plan) {
  const pages = new Map(state.pages);
  const sections = new Map(state.sections);
  const menu = new Map(arr(state.menuDocs).map((d) => [d.id, { ...d }]));
  const cols = { pages, sections, menuItems: menu };
  for (const step of APPLY_ORDER) {
    for (const p of plan[step] ?? []) {
      for (const w of p.writes ?? []) {
        const m = cols[w.col];
        if (w.create) m.set(w.id, { id: w.id, ...w.create });
        else if (w.set && m.has(w.id)) m.set(w.id, { ...m.get(w.id), ...w.set });
      }
    }
  }
  return { pages, sections, menuDocs: [...menu.values()] };
}

/**
 * The whole seed as plans keyed by APPLY_ORDER step. `pages`/`sections` = Map id → doc of the docs it may touch,
 * `menuDocs` = the `brand-styleguide` menuItems docs, `tenants` = app-config ids, `dataByTenant` = Map tid → data.
 * A tenant is planned when it has a data file or a live browse doc; every other tenant sees the base page.
 */
export function planAll({ pages, sections, menuDocs, tenants, dataByTenant, date }) {
  const state = { pages, sections, menuDocs };
  const browseTenants = menuDocs.filter((d) => d.name === ROW_ID && d.action === 'browse' && live(d)).flatMap((d) => arr(d.tenants));
  const candidates = [...new Set([...dataByTenant.keys(), ...browseTenants])].sort();
  const pagePlans = [planBasePage(state, date), ...candidates.map((t) => (
    tenants.includes(t)
      ? planStyleguidePage(t, dataByTenant.get(t), state, date)
      : { step: 'pages', id: forkPageId(t), write: 'warn', reason: `${t} has no app-config; skipped` }))];
  const after = applyInMemory(state, { pages: pagePlans });
  const pageTenants = candidates.filter((t) => live(after.pages.get(forkPageId(t))));
  // `after`: sections created in this run are drafts, so a fork seeded now never switches the link in the same run
  const publishedTenants = pageTenants.filter((t) => hasPublishedFork(after, t));
  return { pages: pagePlans, menu: planMenu(after.menuDocs, { pageTenants, publishedTenants }) };
}
