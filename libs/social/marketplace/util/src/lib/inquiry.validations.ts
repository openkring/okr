import { enforce, staticSuite, test } from 'vest';

import { PFX } from './marketplace-i18n';

export const INQUIRY_MESSAGE_MIN = 10;
export const INQUIRY_MESSAGE_MAX = 2000;

const V = PFX + 'validation.';

/** The e-mail inquiry message of a marketplace listing (spec 1.183 §11.5). */
export const inquiryValidations = staticSuite((message: string) => {
  test('message', V + 'messageTooShort', () => {
    enforce((message ?? '').trim().length).greaterThanOrEquals(INQUIRY_MESSAGE_MIN);
  });
  test('message', V + 'messageTooLong', () => {
    enforce((message ?? '').length).lessThanOrEquals(INQUIRY_MESSAGE_MAX);
  });
});
