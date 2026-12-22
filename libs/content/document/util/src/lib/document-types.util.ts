import { CategoryListModel } from '@okr/shared-models';

/**
 * `document_type` items that belong to a feature block: the type is only offered (filter, pickers) while
 * that block is switched on. Absent = always offered. `drawing` is `DRAWING_DOCUMENT_TYPE` of
 * `@okr/instruments-vectordraw-data-access` (spec 1.239 §13); the literal keeps this util free of that lib.
 */
const TYPE_BLOCKS: Readonly<Record<string, string>> = {
  drawing: 'vectordraw',
};

/**
 * The `document_type` category as the type filter offers it: items of a switched-off block left out.
 * Returns the category itself when nothing is left out, so a computed over it stays referentially stable.
 */
export function offeredDocumentTypes(category: CategoryListModel, isEnabled: (blockId: string) => boolean): CategoryListModel {
  const items = category.items ?? [];
  const offered = items.filter(item => {
    const block = TYPE_BLOCKS[item.name];
    return !block || isEnabled(block);
  });
  return offered.length === items.length ? category : { ...category, items: offered };
}
