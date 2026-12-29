import { enforce, omitWhen, staticSuite, test } from 'vest';

import { DESCRIPTION_LENGTH, LONG_NAME_LENGTH, SHORT_NAME_LENGTH, URL_LENGTH } from '@okr/shared-constants';
import { CongratsModel } from '@okr/shared-models';
import { baseValidations, dateValidations, stringValidations } from '@okr/shared-util-core';

import { isCardLink } from './congrats-card';

export const congratsValidations = staticSuite((model: CongratsModel, tenants: string, tags: string) => {
  baseValidations(model, tenants, tags);
  stringValidations('recipientKey', model.recipientKey, undefined, 0, true);
  stringValidations('title', model.title, LONG_NAME_LENGTH, 0, true);
  stringValidations('text', model.text, DESCRIPTION_LENGTH);
  stringValidations('linkUrl', model.linkUrl, URL_LENGTH);
  stringValidations('linkLabel', model.linkLabel, SHORT_NAME_LENGTH);
  dateValidations('date', model.date);
  test('date', 'required', () => {
    enforce(model.date).isNotBlank();
  });
  omitWhen(!model.linkUrl, () => {
    test('linkUrl', 'urlStart', () => {
      enforce(isCardLink(model.linkUrl)).isTruthy();
    });
  });
});
