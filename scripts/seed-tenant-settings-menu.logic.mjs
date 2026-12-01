/**
 * The AOC rows this script seeds, by name. A test pins each to libs/tenant/util/src/lib/feature-blocks.ts.
 * `tenant-settings`: the app settings (spec 1.174 §9.2). `billing`: «Zahlung & Guthaben» (spec 1.149).
 */
export const ROWS = {
  'tenant-settings': { url: '/tenant/settings', action: 'navigate', roleNeeded: 'admin', icon: 'settings', label: '@item.tenant-settings' },
  billing: { url: '/billing', action: 'navigate', roleNeeded: 'admin', icon: 'invoice', label: '@item.billing' },
};
/** The default row (the script's first use). */
export const ROW_NAME = 'tenant-settings';
export const ROW_SPEC = ROWS[ROW_NAME];
/** Forks keep the name of the shared doc, so every AOC submenu is found by it. */
export const PARENT_NAME = 'aoc-menu';
/** The catalogue closes the submenu with this row. */
export const CLOSING_DIVIDER = 'divider_empty';

export const USAGE = `Usage: node scripts/seed-tenant-settings-menu.mjs [--row <${Object.keys(ROWS).join('|')}>] [--dry-run | --apply [--allow-unreleased-labels]]`;

/** CLI args → { apply, row } or { error }. Dry run and `tenant-settings` are the defaults. */
export function parseArgs(args) {
  const rest = [...args];
  let row = ROW_NAME;
  const at = rest.indexOf('--row');
  if (at >= 0) {
    row = rest[at + 1];
    if (!Object.hasOwn(ROWS, row ?? '')) return { error: USAGE };
    rest.splice(at, 2);
  }
  const known = ['--apply', '--dry-run', '--allow-unreleased-labels'];
  if (rest.some((a) => !known.includes(a))) return { error: USAGE };
  const apply = rest.includes('--apply');
  if (apply && rest.includes('--dry-run')) return { error: USAGE };
  return { apply, row };
}

const arr = (v) => (Array.isArray(v) ? v : []);

/** Union (sorted) of the tenants of every live AOC submenu, forks included. */
export function collectTenants(parentDocs) {
  return [...new Set(parentDocs.filter((d) => d.isArchived !== true).flatMap((d) => arr(d.tenants)))].sort();
}

/** The create() doc of the row: the field template of the AOC phase scripts. */
function rowDoc(tenants, name) {
  const s = ROWS[name];
  return {
    name, url: s.url, action: s.action, roleNeeded: s.roleNeeded, icon: s.icon, label: s.label,
    tenants, menuItems: [], data: [], description: '', tags: '', isArchived: false,
    index: `n:${name} a:${s.action} k:${name}`,
  };
}

/**
 * `existing` = every doc with the row's name. Create (id = name) / extend tenants / skip. Tenants only ever grow and no
 * other field is touched. An archived doc, a fork and a duplicate need a decision by hand: warn, and write nothing.
 */
export function planRow(existing, tenants, ROW_NAME = 'tenant-settings') {
  const want = [...new Set(tenants)].sort();
  if (want.length === 0) return { id: ROW_NAME, action: 'warn', tenants: [], reason: `no live ${PARENT_NAME} doc; nothing to seed` };
  if (existing.length > 1) {
    return { id: ROW_NAME, action: 'warn', tenants: [], reason: `${existing.length} docs named ${ROW_NAME} (${existing.map((d) => d.id).join(', ')}); not guessing` };
  }
  if (existing.length === 0) return { id: ROW_NAME, action: 'create', tenants: want, doc: rowDoc(want, ROW_NAME), reason: `create for [${want.join(', ')}]` };
  const [doc] = existing;
  const have = arr(doc.tenants);
  if (doc.isArchived === true) return { id: doc.id, action: 'warn', tenants: [], reason: `archived (${doc.id}); not revived` };
  if (doc.id !== ROW_NAME) return { id: doc.id, action: 'warn', tenants: have, reason: `only doc is a fork (${doc.id}); left alone` };
  const missing = want.filter((t) => !have.includes(t));
  const all = [...have, ...missing].sort();
  return missing.length === 0
    ? { id: doc.id, action: 'skip', tenants: have, reason: 'row exists for all tenants' }
    : { id: doc.id, action: 'extend', tenants: all, missing, reason: `add tenants [${missing.join(', ')}]` };
}

/**
 * An AOC submenu gets the row before its closing divider (the last `divider_empty`), at the end when it has none. Listed
 * already: left as it is, wherever it stands. Every other entry keeps its place. `rowTenants` = the tenants the row has
 * after the plan: a submenu with a tenant outside it is left alone, or that tenant would see «Missing: tenant-settings».
 */
export function planParent(doc, rowTenants, ROW_NAME = 'tenant-settings') {
  const before = arr(doc.menuItems);
  const base = { id: doc.id, menuItems: before };
  if (doc.isArchived === true) return { ...base, action: 'warn', reason: 'archived; left alone' };
  if (before.includes(ROW_NAME)) return { ...base, action: 'skip', reason: 'lists the row' };
  const uncovered = arr(doc.tenants).filter((t) => !rowTenants.includes(t));
  if (uncovered.length) return { ...base, action: 'warn', reason: `the row does not cover [${uncovered.join(', ')}]; not linked` };
  const at = before.lastIndexOf(CLOSING_DIVIDER);
  const pos = at < 0 ? before.length : at;
  const menuItems = [...before.slice(0, pos), ROW_NAME, ...before.slice(pos)];
  return { id: doc.id, action: 'update', menuItems, reason: `insert ${at < 0 ? 'at the end' : `before ${CLOSING_DIVIDER}`} → [${menuItems.join(', ')}]` };
}
