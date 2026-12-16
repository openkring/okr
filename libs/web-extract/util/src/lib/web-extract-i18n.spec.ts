import { describe, expect, it } from 'vitest';

import { extractErrorKey } from './web-extract-i18n';

describe('extractErrorKey', () => {
  it('takes the reason the function sent', () => {
    expect(extractErrorKey({ details: { reason: 'refused' } })).toBe('error_refused');
  });

  it('falls back to failed for anything else', () => {
    expect(extractErrorKey({ details: { reason: 'nonsense' } })).toBe('error_failed');
    expect(extractErrorKey(new Error('timeout'))).toBe('error_failed');
    expect(extractErrorKey(undefined)).toBe('error_failed');
  });
});
