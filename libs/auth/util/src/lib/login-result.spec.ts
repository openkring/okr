import { describe, expect, it } from 'vitest';

import { WRONG_TENANT_LOGIN, toLoginFailure } from './login-result';

describe('toLoginFailure', () => {
  it('collapses the three credential errors into one reason', () => {
    expect(toLoginFailure({ code: 'auth/invalid-credential' })).toBe('wrongCredentials');
    expect(toLoginFailure({ code: 'auth/wrong-password' })).toBe('wrongCredentials');
    expect(toLoginFailure({ code: 'auth/user-not-found' })).toBe('wrongCredentials');
  });

  it('maps the reasons that need their own advice', () => {
    expect(toLoginFailure({ code: 'auth/invalid-email' })).toBe('invalidEmail');
    expect(toLoginFailure({ code: 'auth/user-disabled' })).toBe('disabled');
    expect(toLoginFailure({ code: 'auth/too-many-requests' })).toBe('tooManyAttempts');
    expect(toLoginFailure({ code: 'auth/network-request-failed' })).toBe('network');
  });

  it('falls back to unknown for anything it does not recognise', () => {
    expect(toLoginFailure({ code: 'auth/internal-error' })).toBe('unknown');
    expect(toLoginFailure(new Error('boom'))).toBe('unknown');
    expect(toLoginFailure({ status: 504, message: 'Gateway Timeout' })).toBe('unknown');
    expect(toLoginFailure(undefined)).toBe('unknown');
    expect(toLoginFailure(null)).toBe('unknown');
  });

  it('recognises a sign-in that our blocking function refused', () => {
    // the message the Firebase SDK makes of it: without the server's own code
    const refusal = 'Firebase: ((HTTP request to https://x returned HTTP error 403: {"error":{"message":"sign-in-blocked","status":"PERMISSION_DENIED"}})) (auth/internal-error).';
    expect(toLoginFailure({ code: 'auth/internal-error', message: refusal })).toBe('blocked');
    expect(toLoginFailure({ code: 'auth/internal-error', message: 'BLOCKING_FUNCTION_ERROR_RESPONSE : ((x))' })).toBe('blocked');
    expect(toLoginFailure({ code: 'auth/internal-error', message: 'Firebase: Error (auth/internal-error).' })).toBe('unknown');
    expect(toLoginFailure({ code: 'auth/other', message: refusal })).toBe('unknown');
  });

  it('maps the callable answers of the Benutzername login', () => {
    expect(toLoginFailure({ code: 'functions/unauthenticated' })).toBe('wrongCredentials');
    expect(toLoginFailure({ code: 'functions/resource-exhausted' })).toBe('tooManyAttempts');
    expect(toLoginFailure({ code: 'functions/unavailable' })).toBe('network');
  });

  it('names a login of another tenant', () => {
    expect(toLoginFailure({ code: WRONG_TENANT_LOGIN })).toBe('wrongTenant');
  });
});
