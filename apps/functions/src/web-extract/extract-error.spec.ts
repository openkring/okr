import { describe, expect, it } from 'vitest';

import { BlockedUrlError } from '../_gateway/ssrf';
import { ExtractError, statusError, toExtractError } from './extract-error';

const withCode = (code: string) => Object.assign(new Error('x'), { code });

describe('toExtractError', () => {
  it.each([
    [withCode('ENOTFOUND'), 'notFound'],
    [new BlockedUrlError('Host x does not resolve'), 'notFound'],
    [new BlockedUrlError('Host x resolves to a private address'), 'invalid'],
    [withCode('ETIMEDOUT'), 'unavailable'],
    [withCode('ECONNREFUSED'), 'unavailable'],
    [withCode('CERT_HAS_EXPIRED'), 'insecure'],
    [withCode('ERR_TLS_CERT_ALTNAME_INVALID'), 'insecure'],
    [withCode('DEPTH_ZERO_SELF_SIGNED_CERT'), 'insecure'],
    [withCode('UNABLE_TO_VERIFY_LEAF_SIGNATURE'), 'insecure'],
    [new ExtractError('refused'), 'refused'],
  ])('%s → %s', (error, code) => expect(toExtractError(error).code).toBe(code));

  it('finds the cause inside an axios error', () => {
    expect(toExtractError(new Error('wrapped', { cause: new BlockedUrlError('Host x does not resolve') })).code).toBe('notFound');
  });
});

describe('statusError', () => {
  it.each([[200, undefined], [404, 'gone'], [410, 'gone'], [401, 'refused'], [403, 'refused'], [429, 'refused'], [503, 'unavailable']])(
    '%s → %s', (status, code) => expect(statusError(status)).toBe(code));
});
