import { describe, expect, it } from 'vitest';
import { errorCode, safeErrorCode } from './error-code';

describe('errorCode and safeErrorCode', () => {
  it.each([[errorCode], [safeErrorCode]])('%o give the code of an error, but the name of a DOMException', (codeOf) => {
    expect(codeOf(Object.assign(new Error('x'), { code: 'unavailable' }))).toBe('unavailable');
    expect(codeOf(Object.assign(new Error('x'), { code: 14 }))).toBe('14');
    expect(codeOf(new DOMException('late', 'TimeoutError'))).toBe('TimeoutError'); // its code is 23
    expect(codeOf(new DOMException('stop', 'AbortError'))).toBe('AbortError');
  });

  it('without a code, only errorCode gives the message', () => {
    expect(errorCode(new TypeError('anna@example.ch'))).toBe('anna@example.ch');
    expect(safeErrorCode(new TypeError('anna@example.ch'))).toBe('TypeError');
    expect(safeErrorCode('anna@example.ch')).toBe('unknown');
  });
});
