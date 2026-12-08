import { describe, expect, it } from 'vitest';

import { assertBooksShared, resolveReceiptAction } from './donor-receipt-auth';

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return (e as { code?: string }).code;
  }
  return undefined;
}

describe('resolveReceiptAction', () => {
  it('resolves the GSS donation receipt action', () => {
    expect(resolveReceiptAction('gss-spende-receipt').templateId).toBe('gss-spendenbestaetigung');
  });

  it('rejects an unknown action id', () => {
    expect(codeOf(() => resolveReceiptAction('nope'))).toBe('invalid-argument');
  });

  it('rejects a non-string action id', () => {
    expect(codeOf(() => resolveReceiptAction(undefined as unknown as string))).toBe('invalid-argument');
  });
});

describe('assertBooksShared', () => {
  it('passes when the books are shared with the caller tenant', () => {
    expect(() => assertBooksShared(['scs'], 'scs')).not.toThrow();
  });

  it('denies a tenant the books are not shared with', () => {
    expect(codeOf(() => assertBooksShared(['scs'], 'kring'))).toBe('permission-denied');
  });

  it('denies when the config has no tenants', () => {
    expect(codeOf(() => assertBooksShared(undefined, 'scs'))).toBe('permission-denied');
  });

  it('denies an empty caller tenant', () => {
    expect(codeOf(() => assertBooksShared([''], ''))).toBe('permission-denied');
  });
});
