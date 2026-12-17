
import { enforce, omitWhen, staticSuite, test } from 'vest';

import { DESCRIPTION_LENGTH, LONG_NAME_LENGTH, WORD_LENGTH } from '@okr/shared-constants';
import { WorkrelModel } from '@okr/shared-models';
import { dateValidations, isAfterOrEqualDate, numberValidations, stringValidations } from '@okr/shared-util-core';

export const workrelValidations = staticSuite((model: WorkrelModel, tenants: string, tags: string) => {
  stringValidations('okey', model.okey);
 // tagValidations('tags', model.tags);
  stringValidations('notes', model.notes, DESCRIPTION_LENGTH);

  // subject (the names are copied from the person/org, so they carry no typing limit)
  stringValidations('subjectKey', model.subjectKey);
  stringValidations('subjectName1', model.subjectName1);
  stringValidations('subjectName2', model.subjectName2);
  stringValidations('subjectType', model.subjectType, WORD_LENGTH);

  // object
  stringValidations('objectKey', model.objectKey);
  stringValidations('objectName', model.objectName);
  stringValidations('objectType', model.objectType, WORD_LENGTH);

  stringValidations('type', model.type);
  stringValidations('label', model.label, LONG_NAME_LENGTH);
  dateValidations('validFrom', model.validFrom);
  dateValidations('validTo', model.validTo);

    // cross field validations
  omitWhen(model.validFrom === '' || model.validTo === '', () => {
    test('validTo', 'ownershipValidToAfterValidFrom', () => {
      enforce(isAfterOrEqualDate(model.validTo, model.validFrom)).isTruthy();
    });
  });

  numberValidations('price', model.price, true, 0, 1000000);
  stringValidations('currency', model.currency);
  stringValidations('periodicity', model.periodicity);
  numberValidations('order', model.order, true, 0, 100);
  stringValidations('state', model.state);
});



