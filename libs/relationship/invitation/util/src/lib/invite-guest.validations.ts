import { enforce, omitWhen, staticSuite, test } from 'vest';
import 'vest/enforce/email';

import { COMMENT_LENGTH, EMAIL_LENGTH, SHORT_NAME_LENGTH } from '@okr/shared-constants';
import { stringValidations } from '@okr/shared-util-core';

import { InviteGuestFormData } from './invite-guest.model';

/** Same caps as the person form (firstName / lastName). */
export const INVITE_GUEST_NAME_LENGTH = SHORT_NAME_LENGTH;
export const INVITE_GUEST_EMAIL_LENGTH = EMAIL_LENGTH;
export const INVITE_GUEST_MESSAGE_LENGTH = COMMENT_LENGTH;

/**
 * Vor- und Nachname und E-Mail-Adresse sind Pflicht (der Gast bekommt den Link per E-Mail),
 * die Nachricht ist freiwillig und hoechstens so lang wie ein Kommentar.
 */
export const inviteGuestValidations = staticSuite((data: InviteGuestFormData) => {
  stringValidations('firstName', data.firstName, INVITE_GUEST_NAME_LENGTH, 0, true);
  stringValidations('lastName', data.lastName, INVITE_GUEST_NAME_LENGTH, 0, true);
  stringValidations('email', data.email, INVITE_GUEST_EMAIL_LENGTH, 0, true);
  omitWhen(typeof data.email !== 'string' || data.email.trim() === '', () => {
    test('email', 'validEmailFormat', () => {
      enforce(data.email.trim()).isEmail();
    });
  });
  stringValidations('message', data.message, INVITE_GUEST_MESSAGE_LENGTH);
});
