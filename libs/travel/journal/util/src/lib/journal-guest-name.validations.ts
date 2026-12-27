import { enforce, omitWhen, staticSuite, test } from 'vest';
import { EMAIL_LENGTH, SHORT_NAME_LENGTH } from '@okr/shared-constants';
import { stringValidations } from '@okr/shared-util-core';

import { isEmailShape, isPlainName } from './journal-guest.util';

/**
 * The name of a guest invited by email (spec 1.232 §5.7): the email comes from the person picker and is shown
 * read-only, or is typed by a guest who adds somebody; first and last name are typed. The server checks the same, `isPlainName` only for a guest's invite.
 */
export interface JournalGuestNameFormModel { email: string; firstName: string; lastName: string }

export const journalGuestNameSuite = staticSuite((model: JournalGuestNameFormModel) => {
  stringValidations('email', model.email, EMAIL_LENGTH, 0, true);
  omitWhen(typeof model.email !== 'string' || model.email.trim() === '', () => {
    test('email', 'validEmailFormat', () => {
      enforce(isEmailShape(model.email)).isTruthy();
    });
  });
  stringValidations('firstName', model.firstName, SHORT_NAME_LENGTH, 0, true);
  stringValidations('lastName', model.lastName, SHORT_NAME_LENGTH, 0, true);
  for (const field of ['firstName', 'lastName'] as const) {
    const name = model[field];
    omitWhen(typeof name !== 'string' || name.trim() === '', () => {
      test(field, 'invalidValue', () => {
        enforce(isPlainName(name)).isTruthy();
      });
    });
  }
});
