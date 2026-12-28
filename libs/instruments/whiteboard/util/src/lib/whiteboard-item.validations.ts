import { staticSuite } from 'vest';

import { DESCRIPTION_LENGTH, LONG_NAME_LENGTH } from '@okr/shared-constants';
import { WhiteboardItem } from '@okr/shared-models';
import { stringValidations, urlValidations } from '@okr/shared-util-core';

/**
 * One canvas item as the item modal edits it: its name (`text`), description, link and colour.
 * Position, size, kind and owner are set by the canvas, not typed, so they carry no rules here.
 * The colour comes from the picker ('' = theme default), so it is checked for type only, never capped.
 */
export const whiteboardItemValidations = staticSuite((item: WhiteboardItem) => {
  stringValidations('text', item.text, LONG_NAME_LENGTH);
  stringValidations('description', item.description, DESCRIPTION_LENGTH);
  urlValidations('url', item.url);
  stringValidations('color', item.color);
});
