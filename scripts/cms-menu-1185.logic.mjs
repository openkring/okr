/**
 * Planning logic of the one-time `cms-menu` migration (spec 1.185 §8). Pure: every function takes plain docs and
 * returns plans; `cms-menu-1185.mjs` reads Firestore, prints the plans and (with --apply) writes them.
 *
 * A plan is `{ step, id, write, reason, writes?, ... }`. `write` is 'create' | 'extend' | 'update' | 'archive' (a
 * write) or 'skip' | 'warn' (none). `writes` are compare-and-set operations the runner executes in ONE transaction
 * per plan: `{ id, create: doc }` (the doc must not exist) or `{ id, expect, set }` (the live doc must still carry
 * `expect`, else the plan is reported CHANGED and nothing is written).
 */

/** Target children per parent (spec §4.1–4.3, §7). A test pins every list to `feature-blocks.ts`. */
export const TARGET = {
  // = CMS_MENU_ORDER: the catalogue co-declares cms-menu from six blocks, so its order is written here (ruling R1).
  'cms-menu': ['sitemap', 'page-all', 'section-all', 'menu-all', 'forms-all', 'learning-rooms', 'cms-masterdata'],
  // the brand style guide moved here from `cms-menu` on 2026-12-01
  'cms-masterdata': ['category-all', 'tag-all', 'icon-all', 'location-all', 'brand-styleguide'],
  // spec 1.189 phase 4 (2026-12-01): «Alle Dateien» replaced `document-all` and `folder-all` in «Dokumente»; kept
  // in step with the catalogue so a re-run of this (already applied) migration cannot put the retired rows back
  // (likewise the two contract rows, which joined «Dokumente» on 2026-12-11)
  'docs-menu': ['document-root', 'templates', 'esign', 'contract-all', 'contract-my'],
  'c-sitemap': ['menu-add', 'gp-exportraw', 'gp-exportxml', 'website-publish', 'website-rollback'],
};

/**
 * Row name → the blocks that declare it (gate 2: the row runs when ANY of them is effective). A test pins it to the
 * catalogue. Shared parents have several owners.
 */
export const ROW_OWNERS = {
  'cms-menu': ['aoc', 'category', 'cms', 'forms', 'geo', 'learning'],
  sitemap: ['cms'], 'page-all': ['cms'], 'section-all': ['cms'], 'menu-all': ['cms'], 'forms-all': ['forms'],
  'learning-rooms': ['learning'], 'cms-masterdata': ['aoc', 'category', 'cms', 'geo'], 'brand-styleguide': ['cms'],
  'category-all': ['category'], 'tag-all': ['aoc'], 'icon-all': ['cms'], 'location-all': ['geo'],
  'docs-menu': ['contracts', 'document', 'esign', 'pdf-template'],
  'contract-all': ['contracts'], 'contract-my': ['contracts'],
  'document-root': ['document'], templates: ['pdf-template'], esign: ['esign'],
  'c-sitemap': ['cms'], 'menu-add': ['cms'], 'gp-exportraw': ['cms'], 'gp-exportxml': ['cms'],
  'website-publish': ['cms'], 'website-rollback': ['cms'],
  'test-sections': ['cms'],
};

/** Rows that leave `cms-menu` (spec §2.1, §4.2–4.4, §6.2). Any other non-target name is tenant-authored and kept. */
export const LEAVING = [
  'cms-graph', 'cms-website-sitemap', 'document-all', 'folder-all', 'templates', 'esign', 'category-all', 'tag-all',
  'icon-all', 'location-all', 'test-sections', 'alias-all', 'alias-spaces', 'brand-styleguide',
];

/** Retired docs (spec §6.2), archived by name. The brand-styleguide browse docs are Task 7's (ruling R3). */
export const ARCHIVE = ['cms-graph', 'cms-website-sitemap', 'c-graphpage'];

/** The new shared parents, created/extended in the 'parents' step. */
export const NEW_PARENTS = ['cms-masterdata', 'docs-menu', 'c-sitemap'];
const SHARED_ID = 'cms-menu';
const SHOWCASE = { parent: 'c-sections', row: 'test-sections' };

/** Leaves the 'rows' step makes sure exist for every tenant whose post-plan menus list them. */
export const LEAVES = [...new Set([...Object.values(TARGET).flat(), SHOWCASE.row])].filter((n) => !NEW_PARENTS.includes(n));

/**
 * --apply write order. Rows exist before a parent lists them; parents before cms-menu / the root list them;
 * forks merge only after their cms-menu list was rewritten (the merge re-checks the lists); retired docs last.
 */
export const APPLY_ORDER = ['rows', 'parents', 'cms-menu', 'root', 'c-sections', 'merge-forks', 'archive'];

export const RELEASE_FIRST =
  'Run --apply only after the app release that ships /private/sitemap, the AOC alias cards, the c-sections showcase entry and the @item.sitemap/docs-menu/cms-masterdata labels is live on every app, and after the functions deploy (applyFeatureSelection carries the new catalogue) — otherwise content admins lose rows or see raw keys.';
export const USAGE = `Usage: node scripts/cms-menu-1185.mjs [--dry-run | --apply --released [--allow-unreleased-labels]]\n${RELEASE_FIRST}`;

/** CLI args → { apply }. Throws the usage on an unknown flag, and --apply without --released. */
export function parseArgs(args) {
  const known = ['--apply', '--dry-run', '--released', '--allow-unreleased-labels'];
  if (args.some((a) => !known.includes(a))) throw new Error(USAGE);
  const apply = args.includes('--apply');
  if (apply && args.includes('--dry-run')) throw new Error(USAGE);
  if (apply && !args.includes('--released')) throw new Error(`--apply needs --released.\n${USAGE}`);
  return { apply };
}

const arr = (v) => (Array.isArray(v) ? v : []);
const asSet = (v) => (v instanceof Set ? v : new Set(arr(v)));
const live = (d) => d.isArchived !== true;
const sameList = (a, b) => a.length === b.length && a.every((n, i) => n === b[i]);
const list = (xs) => `[${xs.join(', ')}]`;
const uniq = (xs) => [...new Set(xs)];

/** Does `name` run for a tenant with these effective blocks? A row without catalogue owner always runs. */
export function rowRuns(name, blocks) {
  const owners = ROW_OWNERS[name];
  return !owners || owners.some((b) => asSet(blocks).has(b));
}

/** A field value for comparing: missing is null, and for `url` and `label` an empty string is missing too. */
const BLANK_IS_MISSING = ['url', 'label'];
const fieldValue = (d, k) => {
  const v = d?.[k] ?? null;
  return v === '' && BLANK_IS_MISSING.includes(k) ? null : v;
};

/** Does the live doc still carry the `expect` values? (arrays by order, booleans with a missing field = false,
 * other values with a missing field = null) */
export function matchesExpect(doc, expect) {
  return Object.entries(expect).every(([k, v]) => {
    if (Array.isArray(v)) return sameList(arr(doc?.[k]), v);
    if (typeof v === 'boolean') return (doc?.[k] ?? false) === v;
    return fieldValue(doc, k) === fieldValue({ [k]: v }, k);
  });
}

/** Per-tenant fields a fork may have changed; a merge that ignored them would silently drop the change. */
export const MERGE_FIELDS = ['roleNeeded', 'label', 'icon', 'action', 'url'];
const fieldsOf = (d) => Object.fromEntries(MERGE_FIELDS.map((k) => [k, fieldValue(d, k)]));

const setWrite = (doc, set) => ({ id: doc.id, expect: Object.fromEntries(Object.keys(set).map((k) => [k, k === 'isArchived' ? doc.isArchived === true : arr(doc[k])])), set });

/**
 * A cms-menu doc becomes the full §4.1 list (CMS_MENU_ORDER, ruling R9: gate 2 hides a row whose block is off),
 * followed by any tenant-authored row it listed (not a target, not a known leaver) — never dropped. An archived fork
 * is skipped (merged earlier); the archived shared doc is reported.
 */
export function planCmsMenu(doc) {
  const before = arr(doc.menuItems);
  const base = { step: 'cms-menu', id: doc.id, menuItems: before };
  if (!live(doc)) {
    return doc.id === SHARED_ID
      ? { ...base, write: 'warn', reason: 'shared cms-menu is archived; left alone' }
      : { ...base, write: 'skip', reason: 'archived fork' };
  }
  const target = TARGET['cms-menu'];
  const extras = uniq(before.filter((n) => !target.includes(n) && !LEAVING.includes(n)));
  const menuItems = [...target, ...extras];
  if (sameList(menuItems, before)) return { ...base, write: 'skip', reason: 'already migrated' };
  const removed = before.filter((n) => !menuItems.includes(n));
  const reason = [
    removed.length ? `remove ${list(removed)}` : '',
    `rows ${list(target)}`,
    extras.length ? `keep ${list(extras)}` : '',
  ].filter(Boolean).join('; ');
  return { ...base, write: 'update', menuItems, reason, writes: [setWrite(doc, { menuItems })] };
}

/** Insert `docs-menu` into a root menu right after `cms-menu` (D7), when any of its blocks runs for the tenant. */
export function planRootInsert(rootDoc, effectiveBlocks) {
  const before = arr(rootDoc.menuItems);
  const base = { step: 'root', id: rootDoc.id, menuItems: before };
  if (!live(rootDoc)) return { ...base, write: 'warn', reason: 'root menu is archived; left alone' };
  if (before.includes('docs-menu')) return { ...base, write: 'skip', reason: 'docs-menu already listed' };
  if (!rowRuns('docs-menu', effectiveBlocks)) {
    return { ...base, write: 'skip', reason: `none of ${list(ROW_OWNERS['docs-menu'])} effective; no docs-menu` };
  }
  const at = before.indexOf('cms-menu');
  const menuItems = at < 0 ? [...before, 'docs-menu'] : [...before.slice(0, at + 1), 'docs-menu', ...before.slice(at + 1)];
  const reason = at < 0 ? 'no cms-menu in the root; docs-menu appended at the end' : 'insert docs-menu after cms-menu';
  return { ...base, write: 'update', menuItems, reason, writes: [setWrite(rootDoc, { menuItems })] };
}

/** Append `row` to a context menu (the c-sections showcase entry, spec §4.4). */
export function planAppend(doc, row) {
  const before = arr(doc.menuItems);
  const base = { step: SHOWCASE.parent, id: doc.id, menuItems: before };
  if (!live(doc)) return { ...base, write: 'skip', reason: 'archived' };
  if (before.includes(row)) return { ...base, write: 'skip', reason: `${row} already listed` };
  const menuItems = [...before, row];
  return { ...base, write: 'update', menuItems, reason: `append ${row}`, writes: [setWrite(doc, { menuItems })] };
}

/** The create() doc for a row: the picker's field template (menu-seed.util.ts). */
function rowDoc(name, spec, tenants, menuItems) {
  return {
    name, url: spec.url, action: spec.action, roleNeeded: spec.roleNeeded, icon: spec.icon, label: spec.label,
    ...(spec.iconAlt ? { iconAlt: spec.iconAlt } : {}), ...(spec.labelAlt ? { labelAlt: spec.labelAlt } : {}),
    tenants, menuItems, data: [], description: '', tags: '', isArchived: false, index: `n:${name} a:${spec.action} k:${name}`,
  };
}

/**
 * Make sure a doc named `name` covers every tenant of `wantTenants`. `existing` = every doc with that name.
 * A tenant already covered by one live doc (shared or fork) is left alone — a fork whose url/action differs from the
 * catalogue is noted. Uncovered tenants are added to the shared doc (id = name, or the one legacy doc without
 * `forkedFrom` and without a `<name>_` id), which is created when missing. For a parent, `menuItems` is its planned
 * child list: set on create, corrected on the shared doc (tenant-authored extras kept). Tenants only ever grow.
 */
export function planRow(existing, name, wantTenants, spec, menuItems) {
  const want = uniq(wantTenants).sort();
  const docs = existing.filter(live);
  const step = NEW_PARENTS.includes(name) ? 'parents' : 'rows';
  const base = { step, id: name, name, notes: [] };
  const byId = docs.filter((d) => d.id === name);
  const cands = byId.length ? byId : docs.filter((d) => !d.forkedFrom && !d.id.startsWith(`${name}_`));
  if (cands.length > 1) {
    return { ...base, write: 'warn', reason: `${cands.length} shared candidates for ${name} (${cands.map((d) => d.id).join(', ')}); not guessing` };
  }
  const [shared] = cands;
  const missing = [];
  for (const t of want) {
    const cov = docs.filter((d) => arr(d.tenants).includes(t));
    if (cov.length > 1) base.notes.push(`${cov.length} live docs cover ${t} (${cov.map((d) => d.id).join(', ')}); left alone`);
    else if (cov.length === 1) {
      const [d] = cov;
      if (spec && d !== shared && (d.action !== spec.action || d.url !== spec.url)) {
        base.notes.push(`${d.id} covers ${t} with action ${d.action} (${d.url}), not the catalogue's ${spec.action} (${spec.url}); left alone`);
      }
    } else missing.push(t);
  }
  if (!shared) {
    if (!missing.length) return { ...base, write: 'skip', reason: want.length ? 'every tenant covered' : 'no tenant lists it' };
    const archived = existing.find((d) => d.id === name && !live(d));
    if (archived) return { ...base, write: 'warn', reason: `shared ${name} is archived; not revived, ${list(missing)} uncovered` };
    if (!spec) return { ...base, write: 'warn', reason: `no catalogue spec for ${name}; ${list(missing)} uncovered` };
    const doc = rowDoc(name, spec, missing, menuItems ?? []);
    return { ...base, write: 'create', doc, reason: `create for ${list(missing)}${menuItems ? ` → ${list(doc.menuItems)}` : ''}`, writes: [{ id: name, create: doc }] };
  }
  base.id = shared.id;
  if (spec && (shared.action !== spec.action || shared.url !== spec.url)) {
    base.notes.push(`${shared.id} has action ${shared.action} (${shared.url}), the catalogue ${spec.action} (${spec.url}); not overwritten`);
  }
  const set = {};
  if (missing.length) set.tenants = uniq([...arr(shared.tenants), ...missing]).sort();
  if (menuItems) {
    const extras = arr(shared.menuItems).filter((n) => !menuItems.includes(n) && !(TARGET[name] ?? []).includes(n));
    const items = [...menuItems, ...extras];
    if (!sameList(items, arr(shared.menuItems))) set.menuItems = items;
  }
  if (!Object.keys(set).length) return { ...base, write: 'skip', reason: 'covers every tenant' };
  const reason = [missing.length ? `add tenants ${list(missing)}` : '', set.menuItems ? `menuItems → ${list(set.menuItems)}` : ''].filter(Boolean).join('; ');
  return { ...base, write: set.menuItems ? 'update' : 'extend', reason, writes: [setWrite(shared, set)] };
}

/**
 * Union (sorted) of the tenants of every live doc listing `name` (ruling R9: a listed row's doc covers every tenant of
 * the parent, so gate 1 never yields «Missing:»; gate 2 hides it where its block is off).
 */
export function collectTenants(docs, name) {
  const out = new Set();
  for (const d of docs) {
    if (!live(d) || !arr(d.menuItems).includes(name)) continue;
    for (const t of arr(d.tenants)) out.add(t);
  }
  return [...out].sort();
}

const diff = (a, b) => {
  const plus = a.filter((n) => !b.includes(n));
  const minus = b.filter((n) => !a.includes(n));
  const parts = [plus.length ? `+${list(plus)}` : '', minus.length ? `-${list(minus)}` : ''].filter(Boolean);
  return parts.length ? parts.join(' ') : 'order';
};

/**
 * D1: a fork whose (planned) menuItems AND MERGE_FIELDS equal the shared doc's merges back — its tenants join the
 * shared doc and the fork is archived, in one transaction guarded by both lists and fields. A fork that differs
 * stays a fork (WARN naming the hand-made rows or the differing fields).
 */
export function planForkMerge(sharedDoc, forkDocs) {
  const sharedItemsNow = arr(sharedDoc.menuItems);
  const lines = [];
  const merged = [];
  for (const f of forkDocs) {
    const items = arr(f.menuItems);
    const fields = MERGE_FIELDS.filter((k) => fieldValue(f, k) !== fieldValue(sharedDoc, k));
    if (fields.length) {
      const what = fields.map((k) => `${k} ${JSON.stringify(fieldValue(f, k))} ≠ ${JSON.stringify(fieldValue(sharedDoc, k))}`).join(', ');
      lines.push({ step: 'merge-forks', id: f.id, write: 'warn', reason: `differs from ${sharedDoc.id} in ${what}; stays a fork — merge by hand` });
    } else if (sameList(items, sharedItemsNow)) {
      merged.push(f);
      lines.push({ step: 'merge-forks', id: f.id, write: 'archive', reason: `equals ${sharedDoc.id}; ${list(arr(f.tenants))} join ${sharedDoc.id}, fork archived` });
    } else {
      const own = items.filter((n) => !sharedItemsNow.includes(n));
      const keep = own.length ? `; hand-made rows ${list(own)} kept — merge by hand` : '';
      lines.push({ step: 'merge-forks', id: f.id, write: 'warn', reason: `differs from ${sharedDoc.id} (${diff(items, sharedItemsNow)}); stays a fork${keep}` });
    }
  }
  const base = { step: 'merge-forks', id: sharedDoc.id, lines };
  if (!merged.length) return { ...base, write: 'skip', tenants: arr(sharedDoc.tenants), reason: 'no fork to merge', writes: [] };
  const joining = uniq(merged.flatMap((f) => arr(f.tenants))).filter((t) => !arr(sharedDoc.tenants).includes(t));
  const tenants = [...arr(sharedDoc.tenants), ...joining];
  const writes = [
    { id: sharedDoc.id, expect: { menuItems: sharedItemsNow, tenants: arr(sharedDoc.tenants), ...fieldsOf(sharedDoc) }, set: { tenants } },
    ...merged.map((f) => ({ id: f.id, expect: { menuItems: arr(f.menuItems), tenants: arr(f.tenants), isArchived: false, ...fieldsOf(f) }, set: { isArchived: true } })),
  ];
  return { ...base, write: 'update', tenants, reason: `merge ${merged.map((f) => f.id).join(', ')} → tenants ${list(tenants)}`, writes };
}

/** A retired doc: archive unless already archived or another live menu still lists its name. */
export function planArchive(doc, referrers) {
  const base = { step: 'archive', id: doc.id };
  if (!live(doc)) return { ...base, write: 'skip', reason: 'already archived' };
  if (referrers.length) {
    return { ...base, write: 'warn', reason: `${doc.name} still listed by ${list(referrers.map((r) => `${r.id} (${r.name})`))}; not archived` };
  }
  return { ...base, write: 'archive', reason: `${doc.name} retired (spec 1.185)`, writes: [setWrite(doc, { isArchived: true })] };
}

/** Apply the plans' writes to a copy of `docs` (the post-plan view; also the dry run's "after"). */
export function applyInMemory(docs, plan) {
  const byId = new Map(docs.map((d) => [d.id, { ...d }]));
  for (const step of APPLY_ORDER) {
    for (const p of plan[step] ?? []) {
      for (const w of p.writes ?? []) {
        if (w.create) byId.set(w.id, { id: w.id, ...w.create });
        else if (byId.has(w.id)) byId.set(w.id, { ...byId.get(w.id), ...w.set });
      }
    }
  }
  return [...byId.values()];
}

/**
 * The whole migration as plans, keyed by APPLY_ORDER step (+ `mergeLines`).
 * `docs` = the whole `menuItems` collection (`{ id, ...data }`), `tenants` = app-config ids, `effByTenant` =
 * Map tenant → Set of effective blocks, `specs` = catalogue spec by name.
 */
export function planAll({ docs, tenants, effByTenant, specs }) {
  const byName = (n) => docs.filter((d) => d.name === n).sort((a, b) => a.id.localeCompare(b.id));
  const eff = (t) => effByTenant.get(t) ?? new Set();

  const cmsMenu = byName('cms-menu').map((d) => planCmsMenu(d));
  const root = tenants.map((t) => {
    // the root's id equals its name by convention; fall back to the name so a tenant is never skipped silently
    const r = docs.find((d) => d.id === `main_${t}`) ?? docs.find((d) => d.name === `main_${t}` && live(d));
    return r ? planRootInsert(r, eff(t)) : { step: 'root', id: `main_${t}`, write: 'warn', reason: 'no root menu' };
  });
  const cSections = byName(SHOWCASE.parent).map((d) => planAppend(d, SHOWCASE.row));
  const p1 = applyInMemory(docs, { 'cms-menu': cmsMenu, root, 'c-sections': cSections });

  const parentTenants = {
    'cms-masterdata': collectTenants(p1, 'cms-masterdata'),
    'docs-menu': collectTenants(p1, 'docs-menu'),
    // a context menu: reached through its route, listed by no parent
    'c-sitemap': tenants.filter((t) => rowRuns('c-sitemap', eff(t))).sort(),
  };
  const parents = NEW_PARENTS.map((n) =>
    planRow(byName(n), n, parentTenants[n], specs[n], TARGET[n]));
  const p2 = applyInMemory(p1, { parents });

  const rows = LEAVES.map((n) => planRow(byName(n), n, collectTenants(p2, n), specs[n]));

  const shared = p1.find((d) => d.id === SHARED_ID);
  let mergeLines = [];
  let mergeForks = [];
  if (!shared || !live(shared)) {
    mergeForks = [{ step: 'merge-forks', id: SHARED_ID, write: 'warn', reason: 'no live shared cms-menu; forks not merged' }];
  } else {
    const forks = p1.filter((d) => d.name === 'cms-menu' && d.id !== SHARED_ID && live(d));
    const m = planForkMerge(shared, forks.sort((a, b) => a.id.localeCompare(b.id)));
    mergeLines = m.lines;
    mergeForks = [m];
  }
  const p3 = applyInMemory(p2, { 'merge-forks': mergeForks });

  const archive = ARCHIVE.flatMap((n) => byName(n).map((d) =>
    planArchive(d, p3.filter((r) => r.id !== d.id && live(r) && arr(r.menuItems).includes(n)))));

  return { rows, parents, 'cms-menu': cmsMenu, root, 'c-sections': cSections, 'merge-forks': mergeForks, archive, mergeLines };
}

/** Markdown table: per tenant, the cms-menu doc it resolves to before → after, and whether its root lists docs-menu. */
export function tenantTable(tenants, before, after) {
  const cmsOf = (docs, t) => docs.filter((d) => d.name === 'cms-menu' && live(d) && arr(d.tenants).includes(t));
  const fmt = (ds, rows) => (ds.length ? ds.map((d) => `${d.id} (${arr(d.menuItems).length})${rows ? `: ${arr(d.menuItems).join(', ')}` : ''}`).join(' + ') : '—');
  const lines = ['| Tenant | Before | After | docs-menu in root |', '|---|---|---|---|'];
  for (const t of tenants) {
    const rootDoc = after.find((d) => d.id === `main_${t}`);
    lines.push(`| ${t} | ${fmt(cmsOf(before, t), false)} | ${fmt(cmsOf(after, t), true)} | ${arr(rootDoc?.menuItems).includes('docs-menu') ? 'yes' : 'no'} |`);
  }
  return lines;
}
