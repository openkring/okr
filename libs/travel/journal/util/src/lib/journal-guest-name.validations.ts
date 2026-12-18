import { staticSuite } from 'vest';
import { SHORT_NAME_LENGTH } from '@okr/shared-constants';
import { stringValidations } from '@okr/shared-util-core';

/**
 * The name of a guest invited by email (spec 1.232 §5.7): the email comes from the person picker and is shown
 * read-only; first and last name are typed. The server applies the same cap.
 */
export interface JournalGuestNameFormModel { email: string; firstName: string; lastName: string }

export const journalGuestNameSuite = staticSuite((model: JournalGuestNameFormModel) => {
  stringValidations('firstName', model.firstName, SHORT_NAME_LENGTH, 0, true);
  stringValidations('lastName', model.lastName, SHORT_NAME_LENGTH, 0, true);
});
