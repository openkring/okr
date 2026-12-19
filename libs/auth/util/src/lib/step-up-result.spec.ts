import { describe, expect, it } from 'vitest';

import { isReauthRequired, toStepUpFailure, uidOfCustomToken } from './step-up-result';

const err = (code: string, message = ''): Error => Object.assign(new Error(message), { code });
const token = (payload: object): string =>
  `h.${btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}.s`;

describe('isReauthRequired', () => {
  it('needs both the code and the message', () => {
    expect(isReauthRequired(err('functions/failed-precondition', 'reauth-required'))).toBe(true);
    expect(isReauthRequired(err('functions/failed-precondition', 'no-passkey'))).toBe(false);
    expect(isReauthRequired(err('functions/failed-precondition', 'no-email'))).toBe(false);
    expect(isReauthRequired(err('functions/permission-denied', 'reauth-required'))).toBe(false);
  });

  it.each([undefined, null, 'reauth-required', {}, new Error('reauth-required')])('is false for %s', (value) => {
    expect(isReauthRequired(value)).toBe(false);
  });
});

describe('toStepUpFailure', () => {
  it.each([
    ['functions/unauthenticated', 'step-up-failed', 'wrong'],
    ['functions/unauthenticated', 'Unauthenticated', 'error'], // a rejected App Check or ID token
    ['functions/resource-exhausted', '', 'tooMany'],
    ['auth/too-many-requests', '', 'tooMany'],
    ['functions/unavailable', '', 'network'],
    ['functions/deadline-exceeded', '', 'network'],
    ['functions/internal', 'internal', 'network'], // what an offline callable rejects with
    ['auth/network-request-failed', '', 'network'],
    ['functions/permission-denied', '', 'notSelf'],
    ['functions/failed-precondition', 'no-email', 'noEmail'],
    ['functions/failed-precondition', 'no-passkey', 'noPasskey'],
    ['functions/failed-precondition', 'something', 'error'],
    ['auth/user-disabled', '', 'error'],
  ])('%s %s -> %s', (code, message, expected) => {
    expect(toStepUpFailure(err(code, message))).toBe(expected);
  });

  it('knows a cancelled passkey prompt', () => {
    expect(toStepUpFailure(new DOMException('x', 'NotAllowedError'))).toBe('cancelled');
    expect(toStepUpFailure(new DOMException('x', 'AbortError'))).toBe('cancelled');
  });

  it('is error for anything else', () => {
    expect(toStepUpFailure(undefined)).toBe('error');
    expect(toStepUpFailure('x')).toBe('error');
  });
});

describe('uidOfCustomToken', () => {
  it('reads the uid', () => {
    expect(uidOfCustomToken(token({ uid: 'u1', claims: { authProof: 'password', x: '??>>~~' } }))).toBe('u1');
  });

  it.each(['', 'abc', 'a.b.c', token({}), token({ uid: 5 })])('is undefined for %s', (value) => {
    expect(uidOfCustomToken(value)).toBeUndefined();
  });
});
