import { staticSuite } from 'vest';

import { stringValidations } from '@okr/shared-util-core';

import { LIST_ITEM_NAME_LENGTH } from './list-section.util';

/** Validates the text of a list entry: required (not blank), at most LIST_ITEM_NAME_LENGTH characters. */
export const listItemValidations = staticSuite((model: { name: string }) => {
  stringValidations('name', model.name, LIST_ITEM_NAME_LENGTH, 0, true);
});
