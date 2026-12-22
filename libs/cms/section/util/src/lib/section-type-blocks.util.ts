import { CategoryListModel } from '@okr/shared-models';

/**
 * `section_type` items that belong to a feature block: the picker offers the type only while that block is
 * switched on. Absent = always offered. `vector` (spec 1.239 §13) follows `vectordraw`.
 */
const SECTION_TYPE_BLOCKS: Readonly<Record<string, string>> = {
  vector: 'vectordraw',
};

/**
 * The `section_type` category as the section picker offers it: items of a switched-off block left out.
 * Returns the category itself when nothing is left out, so a computed over it stays referentially stable.
 */
export function offeredSectionTypes(category: CategoryListModel, isEnabled: (blockId: string) => boolean): CategoryListModel {
  const items = category.items ?? [];
  const offered = items.filter((item) => {
    const block = SECTION_TYPE_BLOCKS[item.name];
    return !block || isEnabled(block);
  });
  return offered.length === items.length ? category : { ...category, items: offered };
}
