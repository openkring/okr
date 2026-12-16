import { CategoryListModel, WorkrelModel } from '@okr/shared-models';
import { addIndexElement, getItemLabel, isType } from '@okr/shared-util-core';

export function isWorkrel(workrel: unknown, tenantId: string): workrel is WorkrelModel {
  return isType(workrel, new WorkrelModel(tenantId));
}

/**
 * The label to show for a work relationship: its type, or its own label for the custom type.
 * @param preferFunction show the function (stored in `label`) instead of the type whenever there is one
 * @returns a text or an i18n key
 */
export function getWorkrelLabel(workrel: WorkrelModel, types: CategoryListModel, preferFunction = false): string {
  const label = workrel.label?.trim() ?? '';
  if (preferFunction && label) return label;
  return workrel.type === 'custom' ? label : getItemLabel(types, workrel.type);
}


/*-------------------------- search index --------------------------------*/
/**
 * Create an index entry for a given work relationship based on its values.
 * @param workrel the work relationship for which to create the index
 * @returns the index string
 */
export function getWorkrelIndex(workrel: WorkrelModel): string {
  let _index = '';
  _index = addIndexElement(_index, 'sk', workrel.subjectKey);
  _index = addIndexElement(_index, 'sn', workrel.subjectName1 + ' ' + workrel.subjectName2);
  _index = addIndexElement(_index, 'ok', workrel.objectKey);
  _index = addIndexElement(_index, 'on', workrel.objectName);
  return _index;
}

/**
 * Returns a string explaining the structure of the index.
 * This can be used in info boxes on the GUI.
 */
export function getWorkrelIndexInfo(): string {
  return 'sk:subjectKey, sn:subjectName, ok:objectKey, on:objectName';
}
