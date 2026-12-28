
import { enforce, omitWhen, staticSuite, test } from 'vest';

import { DESCRIPTION_LENGTH, LONG_NAME_LENGTH, SHORT_NAME_LENGTH, WORD_LENGTH } from '@okr/shared-constants';
import { PersonalRelModel } from '@okr/shared-models';
import { dateValidations, isAfterOrEqualDate, stringValidations } from '@okr/shared-util-core';

export const personalRelValidations = staticSuite((model: PersonalRelModel, tenants: string, tags: string) => {
  stringValidations('okey', model.okey);
  //tagValidations('tags', model.tags);
  stringValidations('notes', model.notes, DESCRIPTION_LENGTH);

  // subject
  stringValidations('subjectKey', model.subjectKey);
  stringValidations('subjectFirstName', model.subjectFirstName, LONG_NAME_LENGTH);
  stringValidations('subjectLastName', model.subjectLastName, LONG_NAME_LENGTH);
  stringValidations('subjectGender', model.subjectGender, WORD_LENGTH);

  // object
  stringValidations('objectKey', model.objectKey);
  stringValidations('objectFirstName', model.objectFirstName, LONG_NAME_LENGTH);
  stringValidations('objectLastName', model.objectLastName, LONG_NAME_LENGTH);
  stringValidations('objectGender', model.objectGender, WORD_LENGTH);

  stringValidations('type', model.type);
  stringValidations('label', model.label, SHORT_NAME_LENGTH);
  dateValidations('validFrom', model.validFrom);
  dateValidations('validTo', model.validTo);

    // cross field validations
  omitWhen(model.validFrom === '' || model.validTo === '', () => {
    test('validTo', 'ownershipValidToAfterValidFrom', () => {
      enforce(isAfterOrEqualDate(model.validTo, model.validFrom)).isTruthy();
    });
  });
});



