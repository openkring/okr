/** The row this script seeds. A test pins it to libs/tenant/util/src/lib/feature-blocks.ts. */
export const ROW_NAME = 'contract-add-from-template';
export const ROW_SPEC = { url: 'addFromTemplate', action: 'call', roleNeeded: 'treasurer', icon: 'document', label: '@item.contract-add-from-template' };
/** Forks keep the name of the shared doc, so every copy of the menu is found by it. */
export const PARENT_NAME = 'c-contracts';
export const BLOCK_ID = 'contracts';

export const USAGE = 'Usage: node scripts/seed-contract-template-menu.mjs [--dry-run | --apply [--allow-unreleased-labels]]';

/** CLI args → { apply } or { error }. Dry run is the default. */
export function parseArgs(args) {
  const known = ['--apply', '--dry-run', '--allow-unreleased-labels'];
  if (args.some((a) => !known.includes(a))) return { error: USAGE };
  const apply = args.includes('--apply');
  if (apply && args.includes('--dry-run')) return { error: USAGE };
  return { apply };
}

const arr = (v) => (Array.isArray(v) ? v : []);

/** The tenants (sorted) that have the block and share or own a live menu. */
export function collectTenants(parentDocs, withBlock) {
  const all = parentDocs.filter((d) => d.isArchived !== true).flatMap((d) => arr(d.tenants));
  return [...new Set(all)].filter((t) => withBlock.includes(t)).sort();
}

/**
 * `existing` = every doc with the row's name. Create (id = name) / extend tenants / skip. Tenants only ever grow and no
 * other field is touched. An archived doc, a fork and a duplicate need a decision by hand: warn, and write nothing.
 */
export function planRow(existing, tenants) {
  const want = [...new Set(tenants)].sort();
  if (want.length === 0) return { id: ROW_NAME, action: 'warn', tenants: [], reason: `no tenant with the block and a live ${PARENT_NAME} doc; nothing to seed` };
  if (existing.length > 1) {
    return { id: ROW_NAME, action: 'warn', tenants: [], reason: `${existing.length} docs named ${ROW_NAME} (${existing.map((d) => d.id).join(', ')}); not guessing` };
  }
  if (existing.length === 0) {
    const doc = {
      name: ROW_NAME, ...ROW_SPEC, tenants: want, menuItems: [], data: [], description: '', tags: '', isArchived: false,
      index: `n:${ROW_NAME} a:${ROW_SPEC.action} k:${ROW_NAME}`,
    };
    return { id: ROW_NAME, action: 'create', tenants: want, doc, reason: `create for [${want.join(', ')}]` };
  }
  const [doc] = existing;
  const have = arr(doc.tenants);
  if (doc.isArchived === true) return { id: doc.id, action: 'warn', tenants: [], reason: `archived (${doc.id}); not revived` };
  if (doc.id !== ROW_NAME) return { id: doc.id, action: 'warn', tenants: have, reason: `only doc is a fork (${doc.id}); left alone` };
  const missing = want.filter((t) => !have.includes(t));
  return missing.length === 0
    ? { id: doc.id, action: 'skip', tenants: have, reason: 'row exists for all tenants' }
    : { id: doc.id, action: 'extend', tenants: [...have, ...missing].sort(), missing, reason: `add tenants [${missing.join(', ')}]` };
}

/**
 * A menu gets the row at its start; every other entry keeps its place. Listed already: left as it is, wherever it stands.
 * `rowTenants` = the tenants the row has after the plan. A menu is left alone when none of its tenants has the block, or
 * when the row does not cover one that has it: that tenant would see «Missing: contract-add-from-template».
 */
export function planParent(doc, rowTenants, withBlock) {
  const before = arr(doc.menuItems);
  const base = { id: doc.id, menuItems: before };
  if (doc.isArchived === true) return { ...base, action: 'warn', reason: 'archived; left alone' };
  if (before.includes(ROW_NAME)) return { ...base, action: 'skip', reason: `lists the row at position ${before.indexOf(ROW_NAME) + 1}` };
  const users = arr(doc.tenants).filter((t) => withBlock.includes(t));
  if (users.length === 0) return { ...base, action: 'skip', reason: `no tenant with the block «${BLOCK_ID}»` };
  const uncovered = users.filter((t) => !rowTenants.includes(t));
  if (uncovered.length) return { ...base, action: 'warn', reason: `the row does not cover [${uncovered.join(', ')}]; not linked` };
  const menuItems = [ROW_NAME, ...before];
  return { id: doc.id, action: 'update', menuItems, reason: `insert at the start → [${menuItems.join(', ')}]` };
}
