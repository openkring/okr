import { enforce, omitWhen, staticSuite, test } from 'vest';

import { SHORT_NAME_LENGTH } from '@okr/shared-constants';
import { ResourceModel } from '@okr/shared-models';
import { isArrayOfBaseProperties, numberValidations, stringValidations } from '@okr/shared-util-core';

export const ITEM_DIMENSION_MAX_CM = 10000;
export const ITEM_WEIGHT_MAX_KG = 10000;

/** The item of a listing (D11). type/subType/usage/name are generated: no caps (building-forms, length rule 1). */
export const itemValidations = staticSuite((item: ResourceModel) => {
  stringValidations('brand', item.brand, SHORT_NAME_LENGTH);
  stringValidations('model', item.model, SHORT_NAME_LENGTH);
  numberValidations('length', item.length, false, 0, ITEM_DIMENSION_MAX_CM);
  numberValidations('width', item.width, false, 0, ITEM_DIMENSION_MAX_CM);
  numberValidations('height', item.height, false, 0, ITEM_DIMENSION_MAX_CM);
  numberValidations('weight', item.weight, false, 0, ITEM_WEIGHT_MAX_KG);
  omitWhen(item.data === undefined, () => {
    test('data', 'invalidValue', () => {
      enforce(isArrayOfBaseProperties(item.data)).isTruthy();
    });
  });
});
