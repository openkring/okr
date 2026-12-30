import { enforce, omitWhen, staticSuite, test } from 'vest';

import { DESCRIPTION_LENGTH, LONG_NAME_LENGTH, SHORT_NAME_LENGTH, URL_LENGTH } from '@okr/shared-constants';
import { CongratsModel } from '@okr/shared-models';
import { baseValidations, dateValidations, stringValidations } from '@okr/shared-util-core';

import { isCardLink } from './congrats-card';

/** The rules a card and a card template share. */
export function cardTextValidations(model: Pick<CongratsModel, 'title' | 'text' | 'linkUrl' | 'linkLabel'>): void {
  stringValidations('title', model.title, LONG_NAME_LENGTH, 0, true);
  stringValidations('text', model.text, DESCRIPTION_LENGTH);
  stringValidations('linkUrl', model.linkUrl, URL_LENGTH);
  stringValidations('linkLabel', model.linkLabel, SHORT_NAME_LENGTH);
  omitWhen(!model.linkUrl, () => {
    test('linkUrl', 'urlStart', () => {
      enforce(isCardLink(model.linkUrl)).isTruthy();
    });
  });
}

export const congratsValidations = staticSuite((model: CongratsModel, tenants: string, tags: string) => {
  baseValidations(model, tenants, tags);
  stringValidations('recipientKey', model.recipientKey, undefined, 0, true);
  cardTextValidations(model);
  dateValidations('date', model.date);
  test('date', 'required', () => {
    enforce(model.date).isNotBlank();
  });
});
