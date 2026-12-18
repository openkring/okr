import { describe, expect, it } from 'vitest';

import { SECURITY_LOCK_REASON_LENGTH } from './security-lock.util';
import { securityLockValidations } from './security-lock.validations';

describe('securityLockValidations', () => {
  it('requires a reason that is not blank', () => {
    expect(securityLockValidations({ lockReason: '' }).hasErrors('lockReason')).toBe(true);
    expect(securityLockValidations({ lockReason: '  \n ' }).hasErrors('lockReason')).toBe(true);
  });

  it('accepts a normal reason', () => {
    expect(securityLockValidations({ lockReason: 'Verdacht auf einen Angriff' }).isValid()).toBe(true);
  });

  it('has the limit of the function: 500 characters', () => {
    expect(SECURITY_LOCK_REASON_LENGTH).toBe(500);
    expect(securityLockValidations({ lockReason: 'x'.repeat(500) }).isValid()).toBe(true);
    expect(securityLockValidations({ lockReason: 'x'.repeat(501) }).hasErrors('lockReason')).toBe(true);
  });
});
