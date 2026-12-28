
import { staticSuite } from 'vest';

import { LONG_NAME_LENGTH, SHORT_NAME_LENGTH } from '@okr/shared-constants';
import { dateValidations, stringValidations } from '@okr/shared-util-core';

import { CategoryChangeFormModel } from './category-change-form.model';

export const categoryChangeFormValidations = staticSuite((model: CategoryChangeFormModel) => {
  stringValidations('okey', model.okey);
  stringValidations('memberName', model.memberName, LONG_NAME_LENGTH);
  stringValidations('orgName', model.orgName, LONG_NAME_LENGTH);
  dateValidations('dateOfChange', model.dateOfChange);
  stringValidations('membershipCategoryOld', model.membershipCategoryOld, SHORT_NAME_LENGTH, 4, true); 
  stringValidations('membershipCategoryNew', model.membershipCategoryNew, undefined, 0, true); 
});



