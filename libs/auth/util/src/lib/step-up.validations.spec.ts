import { describe, expect, it } from 'vitest';

import { PASSWORD_MAX_LENGTH } from '@okr/shared-constants';

import { stepUpValidations } from './step-up.validations';

describe('stepUpValidations', () => {
  it('accepts a password, short old ones included', () => {
    expect(stepUpValidations({ password: 'abc123' }).isValid()).toBe(true);
    expect(stepUpValidations({ password: 'x'.repeat(PASSWORD_MAX_LENGTH) }).isValid()).toBe(true);
  });

  it.each(['', '   ', 'x'.repeat(PASSWORD_MAX_LENGTH + 1)])('refuses «%s»', (password) => {
    expect(stepUpValidations({ password }).hasErrors('password')).toBe(true);
  });
});
