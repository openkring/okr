/**
 * Planning logic of the spec 1.189 release seed (file browser). Pure: no Firestore, tested by
 * seed-file-browser-1189.test.mjs, which also pins every row to libs/tenant/util/src/lib/feature-blocks.ts.
 */

/** The «Dokumente» submenu: its tenants are the tenants every row is seeded for. Forks keep the name. */
export const PARENT_NAME = 'docs-menu';
/** `document-root` goes directly before this row, i.e. first in «Dokumente». */
export const NEXT_SIBLING = 'document-all';

/**
 * The menu rows, in write order: a context menu only after its own new child, so it never lists a row its
 * tenants cannot read. `children` = the rows a context menu lists; the shared ones exist already.
 */
export const ROWS = [
  {
    name: 'files-view-edit',
    spec: { url: 'editView', action: 'call', roleNeeded: 'contentAdmin', icon: 'settings', label: '@item.files-view-edit' },
  },
  {
    name: 'c-files',
    spec: { url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '' },
    children: ['files-view-edit', 'editmode-toggle', 'files-add', 'folder-add', 'document-export-raw', 'filter-toggle'],
  },
  {
    name: 'document-root',
    spec: { url: '/document/root/c-documents', action: 'navigate', roleNeeded: 'contentAdmin', icon: 'folder-open', label: '@item.document-root' },
    parent: PARENT_NAME,
  },
];

/** The labels the rows need in the live menu bundle (release first). */
export const ROW_LABELS = ROWS.map((r) => r.spec.label).filter((l) => l.startsWith('@item.'));

/** The section-type picker's category and the item the `files` section needs there. */
export const SECTION_TYPE_CATEGORY = 'section_type';
export const SECTION_TYPE_ITEM = { name: 'files', icon: 'folder-open' };

/** What `--only` may name besides the rows: the `section_type` category item. */
export const CATEGORY_PART = 'section_type';

/**
 * Phase 4: the shared `folder-add` row joins the file browser's context menus (it replaces «Ordner»'s own
 * «Ordner hinzufügen»), right after `files-add`. The row exists already; only the menus are extended.
 */
export const FOLDER_ADD_PART = 'folder-add';
export const FOLDER_ADD_INSERTS = [
  { parent: 'c-documents', child: 'folder-add', after: 'files-add' },
  { parent: 'c-files', child: 'folder-add', after: 'files-add' },
];

/**
 * Phase 4 (owner decision Q6): «Alle Dokumente» and «Ordner» leave every «Dokumente» submenu — only one that
 * already lists «Alle Dateien», so no submenu is ever left without a way to the files. The documents stay
 * (the picker never deletes), and so does every other parent: a tenant's own root menu (elab lists its fork
 * `document-all_elab` in `main_elab`) is the tenant's choice and is only reported.
 */
export const RETIRE_PART = 'retire-old-rows';
export const RETIRED_ROWS = ['document-all', 'folder-all'];
export const RETIRE_REQUIRES = 'document-root';

const PARTS = [...ROWS.map((r) => r.name), CATEGORY_PART, FOLDER_ADD_PART, RETIRE_PART];

export const USAGE = `Usage: node scripts/seed-file-browser-1189.mjs [--dry-run | --apply [--allow-unreleased-labels]] [--only <${PARTS.join('|')}>,…]`;

/**
 * CLI args → { apply, only } or { error }. Dry run is the default. `only` = the parts to seed (all when absent),
 * e.g. `--only c-files,files-view-edit` to give saved views their context menu before «Alle Dateien» goes live.
 * A context menu needs its new children: naming `c-files` without `files-view-edit` is refused.
 */
export function parseArgs(args) {
  const known = ['--apply', '--dry-run', '--allow-unreleased-labels'];
  let only = PARTS;
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--only') {
      const value = args[++i];
      if (!value) return { error: USAGE };
      only = value.split(',').map((p) => p.trim()).filter((p) => p.length > 0);
      if (only.length === 0 || only.some((p) => !PARTS.includes(p))) return { error: USAGE };
    } else {
      rest.push(args[i]);
    }
  }
  if (rest.some((a) => !known.includes(a))) return { error: USAGE };
  const apply = rest.includes('--apply');
  if (apply && rest.includes('--dry-run')) return { error: USAGE };
  for (const row of ROWS.filter((r) => only.includes(r.name))) {
    const ownChildren = (row.children ?? []).filter((c) => ROWS.some((r) => r.name === c)); // rows this script creates
    if (ownChildren.some((c) => !only.includes(c))) return { error: `${row.name} needs ${ownChildren.join(', ')} in --only. ${USAGE}` };
  }
  return { apply, only };
}

const arr = (v) => (Array.isArray(v) ? v : []);

/** Union (sorted) of the tenants of every live «Dokumente» submenu, forks included. */
export function collectTenants(parentDocs) {
  return [...new Set(parentDocs.filter((d) => d.isArchived !== true).flatMap((d) => arr(d.tenants)))].sort();
}

/** The create() doc of a row: the field template of seed-tenant-settings-menu.mjs. */
function rowDoc(row, tenants) {
  const s = row.spec;
  return {
    name: row.name, url: s.url, action: s.action, roleNeeded: s.roleNeeded, icon: s.icon, label: s.label,
    tenants, menuItems: [...(row.children ?? [])], data: [], description: '', tags: '', isArchived: false,
    index: `n:${row.name} a:${s.action} k:${row.name}`,
  };
}

/**
 * `existing` = every doc with the row's name. Create (id = name) / extend tenants / skip. Tenants only ever grow and no
 * other field is touched. An archived doc, a fork and a duplicate need a decision by hand: warn, and write nothing.
 */
export function planRow(row, existing, tenants) {
  const name = row.name;
  const want = [...new Set(tenants)].sort();
  if (want.length === 0) return { id: name, action: 'warn', tenants: [], reason: `no live ${PARENT_NAME} doc; nothing to seed` };
  if (existing.length > 1) {
    return { id: name, action: 'warn', tenants: [], reason: `${existing.length} docs named ${name} (${existing.map((d) => d.id).join(', ')}); not guessing` };
  }
  if (existing.length === 0) return { id: name, action: 'create', tenants: want, doc: rowDoc(row, want), reason: `create for [${want.join(', ')}]` };
  const [doc] = existing;
  const have = arr(doc.tenants);
  if (doc.isArchived === true) return { id: doc.id, action: 'warn', tenants: [], reason: `archived (${doc.id}); not revived` };
  if (doc.id !== name) return { id: doc.id, action: 'warn', tenants: have, reason: `only doc is a fork (${doc.id}); left alone` };
  const missing = want.filter((t) => !have.includes(t));
  const all = [...have, ...missing].sort();
  return missing.length === 0
    ? { id: doc.id, action: 'skip', tenants: have, reason: 'row exists for all tenants' }
    : { id: doc.id, action: 'extend', tenants: all, missing, reason: `add tenants [${missing.join(', ')}]` };
}

/**
 * The tenants a context menu's existing children leave uncovered: per child name, the target tenants for which no live
 * doc of that name exists. A tenant listed here would see «Missing: <child>» — reported, never fixed by this script.
 */
export function uncoveredChildren(childDocs, tenants) {
  const result = {};
  for (const [name, docs] of Object.entries(childDocs)) {
    const covered = new Set(docs.filter((d) => d.isArchived !== true).flatMap((d) => arr(d.tenants)));
    const missing = tenants.filter((t) => !covered.has(t));
    if (missing.length) result[name] = missing;
  }
  return result;
}

/**
 * A «Dokumente» submenu gets `rowName` directly before `document-all`, first when it does not list that row. Listed
 * already: left as it is, wherever it stands. Every other entry keeps its place. `rowTenants` = the tenants the row has
 * after the plan: a submenu with a tenant outside it is left alone, or that tenant would see «Missing: <row>».
 */
export function planParent(doc, rowName, rowTenants) {
  const before = arr(doc.menuItems);
  const base = { id: doc.id, menuItems: before };
  if (doc.isArchived === true) return { ...base, action: 'warn', reason: 'archived; left alone' };
  if (before.includes(rowName)) return { ...base, action: 'skip', reason: `lists ${rowName}` };
  const uncovered = arr(doc.tenants).filter((t) => !rowTenants.includes(t));
  if (uncovered.length) return { ...base, action: 'warn', reason: `${rowName} does not cover [${uncovered.join(', ')}]; not linked` };
  const at = before.indexOf(NEXT_SIBLING);
  const pos = at < 0 ? 0 : at;
  const menuItems = [...before.slice(0, pos), rowName, ...before.slice(pos)];
  return { id: doc.id, action: 'update', menuItems, reason: `insert ${at < 0 ? 'first' : `before ${NEXT_SIBLING}`} → [${menuItems.join(', ')}]` };
}

/**
 * The `section_type` category: append the `files` item unless an item of that name exists (wherever it stands).
 * Several live docs of the category (a tenant's own copy) each get it; an archived one is left alone.
 */
export function planCategory(doc) {
  const items = arr(doc.items);
  if (doc.isArchived === true) return { id: doc.id, action: 'warn', items, reason: 'archived; left alone' };
  if (items.some((i) => i?.name === SECTION_TYPE_ITEM.name)) return { id: doc.id, action: 'skip', items, reason: `lists ${SECTION_TYPE_ITEM.name}` };
  return { id: doc.id, action: 'update', items: [...items, { ...SECTION_TYPE_ITEM }], reason: `append item ${SECTION_TYPE_ITEM.name}` };
}

/**
 * Insert `child` into a context menu directly after `after` (at the end without it). Listed already: skip. A
 * menu with a tenant the child does not cover is left alone, or that tenant would see «Missing: <child>».
 */
export function planInsertAfter(doc, child, after, childTenants) {
  const before = arr(doc.menuItems);
  const base = { id: doc.id, menuItems: before };
  if (doc.isArchived === true) return { ...base, action: 'warn', reason: 'archived; left alone' };
  if (before.includes(child)) return { ...base, action: 'skip', reason: `lists ${child}` };
  const uncovered = arr(doc.tenants).filter((t) => !childTenants.includes(t));
  if (uncovered.length) return { ...base, action: 'warn', reason: `${child} does not cover [${uncovered.join(', ')}]; not linked` };
  const at = before.indexOf(after);
  const pos = at < 0 ? before.length : at + 1;
  const menuItems = [...before.slice(0, pos), child, ...before.slice(pos)];
  return { id: doc.id, action: 'update', menuItems, reason: `insert ${child} ${at < 0 ? 'at the end' : `after ${after}`} → [${menuItems.join(', ')}]` };
}

/** The tenants of every live doc of a row (forks included): who can read it. */
export function rowTenants(docs) {
  return [...new Set(docs.filter((d) => d.isArchived !== true).flatMap((d) => arr(d.tenants)))].sort();
}

/**
 * Take the retired rows out of a «Dokumente» submenu — only when it lists `document-root` (or `willListRoot`:
 * the same run inserts it first). Every other entry keeps its place.
 */
export function planRetire(doc, willListRoot = false) {
  const before = arr(doc.menuItems);
  const base = { id: doc.id, menuItems: before };
  if (doc.isArchived === true) return { ...base, action: 'warn', reason: 'archived; left alone' };
  const listed = before.filter((n) => RETIRED_ROWS.includes(n));
  if (listed.length === 0) return { ...base, action: 'skip', reason: `lists none of ${RETIRED_ROWS.join(', ')}` };
  if (!before.includes(RETIRE_REQUIRES) && !willListRoot) {
    return { ...base, action: 'warn', reason: `does not list ${RETIRE_REQUIRES} yet; ${listed.join(', ')} kept` };
  }
  const menuItems = before.filter((n) => !RETIRED_ROWS.includes(n));
  return { id: doc.id, action: 'update', menuItems, reason: `remove ${listed.join(', ')} → [${menuItems.join(', ')}]` };
}

/**
 * The other live parents that still list a retired row after the run — reported, never changed: a tenant's
 * own menu (`main_<tenant>`) or a hand-made submenu.
 */
export function otherRetiredParents(allDocs) {
  return allDocs
    .filter((d) => d.isArchived !== true && d.name !== PARENT_NAME)
    .flatMap((d) => arr(d.menuItems).filter((n) => RETIRED_ROWS.includes(n)).map((n) => ({ id: d.id, row: n, tenants: arr(d.tenants) })));
}
