/**
 * Planning logic of the spec 1.188 seed (UHU help library section, B6). Pure: no Firestore, tested by
 * seed-uhu-library-section-1188.test.mjs.
 */

/** The section-type picker's category and the item the `uhu-library` section needs there. */
export const SECTION_TYPE_CATEGORY = 'section_type';
export const SECTION_TYPE_ITEM = { name: 'uhu-library', icon: 'library' };

const arr = (v) => (Array.isArray(v) ? v : []);

/**
 * The `section_type` category: append the `uhu-library` item unless an item of that name exists (wherever it stands).
 * Several live docs of the category (a tenant's own copy) each get it; an archived one is left alone.
 */
export function planCategory(doc) {
  const items = arr(doc.items);
  if (doc.isArchived === true) return { id: doc.id, action: 'warn', items, reason: 'archived; left alone' };
  if (items.some((i) => i?.name === SECTION_TYPE_ITEM.name)) return { id: doc.id, action: 'skip', items, reason: `lists ${SECTION_TYPE_ITEM.name}` };
  return { id: doc.id, action: 'update', items: [...items, { ...SECTION_TYPE_ITEM }], reason: `append item ${SECTION_TYPE_ITEM.name}` };
}

/** `--apply` is the only flag; anything else is an error. */
export function parseArgs(argv) {
  const unknown = argv.filter((a) => a !== '--apply');
  if (unknown.length) return { error: `unknown argument: ${unknown.join(' ')}` };
  return { apply: argv.includes('--apply') };
}
