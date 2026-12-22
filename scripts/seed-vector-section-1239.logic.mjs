/**
 * Planning logic of the spec 1.239 seed (`vector` section, Task 10). Pure: no Firestore, tested by
 * seed-vector-section-1239.test.mjs.
 */

/** The section-type picker's category and the item the `vector` section needs there. */
export const SECTION_TYPE_CATEGORY = 'section_type';
export const SECTION_TYPE_ITEM = { name: 'vector', icon: 'edit' };

const arr = (v) => (Array.isArray(v) ? v : []);

/**
 * The `section_type` category: append the `vector` item unless an item of that name exists (wherever it stands).
 * Several live docs of the category (a tenant's own copy) each get it; an archived one is left alone.
 * The picker hides the item while the `vectordraw` block is off (`offeredSectionTypes`), so seeding every doc is safe.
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
