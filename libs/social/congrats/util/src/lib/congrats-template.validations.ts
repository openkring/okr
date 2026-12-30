import { staticSuite } from 'vest';

import { SHORT_NAME_LENGTH } from '@okr/shared-constants';
import { CongratsTemplateModel } from '@okr/shared-models';
import { baseValidations, stringValidations } from '@okr/shared-util-core';

import { cardTextValidations } from './congrats.validations';

export const congratsTemplateValidations = staticSuite((model: CongratsTemplateModel, tenants: string, tags: string) => {
  baseValidations(model, tenants, tags);
  stringValidations('senderName', model.senderName, SHORT_NAME_LENGTH, 0, true);
  cardTextValidations(model);
});
