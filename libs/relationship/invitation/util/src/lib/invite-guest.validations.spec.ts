import { describe, expect, it } from 'vitest';

import { COMMENT_LENGTH } from '@okr/shared-constants';

import { newInviteGuestFormData } from './invite-guest.model';
import { INVITE_GUEST_NAME_LENGTH, inviteGuestValidations } from './invite-guest.validations';

const valid = { firstName: 'Anna', lastName: 'Muster', email: 'anna@x.ch', message: '' };

describe('inviteGuestValidations', () => {
  it('rejects an empty form, on every mandatory field', () => {
    const result = inviteGuestValidations(newInviteGuestFormData());
    expect(result.isValid()).toBe(false);
    expect(result.getErrors('firstName').length).toBeGreaterThan(0);
    expect(result.getErrors('lastName').length).toBeGreaterThan(0);
    expect(result.getErrors('email').length).toBeGreaterThan(0);
  });

  it('accepts names and an email address, without a message', () => {
    expect(inviteGuestValidations(valid).isValid()).toBe(true);
  });

  it('rejects an email address without a domain', () => {
    const result = inviteGuestValidations({ ...valid, email: 'anna@' });
    expect(result.getErrors('email').length).toBeGreaterThan(0);
  });

  it('rejects a name over the cap', () => {
    const result = inviteGuestValidations({ ...valid, firstName: 'x'.repeat(INVITE_GUEST_NAME_LENGTH + 1) });
    expect(result.getErrors('firstName').length).toBeGreaterThan(0);
  });

  it('accepts a message up to the comment cap and rejects one over it', () => {
    expect(inviteGuestValidations({ ...valid, message: 'x'.repeat(COMMENT_LENGTH) }).isValid()).toBe(true);
    const result = inviteGuestValidations({ ...valid, message: 'x'.repeat(COMMENT_LENGTH + 1) });
    expect(result.getErrors('message').length).toBeGreaterThan(0);
  });
});
