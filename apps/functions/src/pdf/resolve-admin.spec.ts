import { describe, expect, it } from 'vitest';

import { assertReceiptTemplateAllowed, assertValidTemplateId, hasAdminRole, isLedgerReaderRoles, isReceiptTemplate, receiptBooksOf } from './resolve-admin';

describe('hasAdminRole', () => {
  it('accepts the admin custom claim', () => {
    expect(hasAdminRole({ admin: true }, undefined)).toBe(true);
  });

  it('accepts the contentAdmin custom claim', () => {
    expect(hasAdminRole({ contentAdmin: true }, undefined)).toBe(true);
  });

  it('accepts admin from the Firestore user roles when no claim is set', () => {
    expect(hasAdminRole({}, { admin: true })).toBe(true);
  });

  it('accepts contentAdmin from the Firestore user roles', () => {
    expect(hasAdminRole(undefined, { contentAdmin: true })).toBe(true);
  });

  it('rejects a user with neither claims nor admin roles', () => {
    expect(hasAdminRole({ tenantId: 'scs' }, { registered: true, privileged: true })).toBe(false);
  });

  it('rejects when both sides are missing', () => {
    expect(hasAdminRole(undefined, undefined)).toBe(false);
  });

  it('does not accept truthy non-boolean values', () => {
    expect(hasAdminRole({ admin: 'true' }, { admin: 1 })).toBe(false);
  });
});

describe('isLedgerReaderRoles', () => {
  it.each(['treasurer', 'admin', 'privileged', 'auditor'])('accepts %s', (r) => {
    expect(isLedgerReaderRoles({ [r]: true })).toBe(true);
  });

  it('rejects empty, missing and unrelated roles', () => {
    expect(isLedgerReaderRoles({})).toBe(false);
    expect(isLedgerReaderRoles(undefined)).toBe(false);
    expect(isLedgerReaderRoles({ memberAdmin: true })).toBe(false);
  });
});

describe('isReceiptTemplate', () => {
  it('flags the donation receipt template', () => {
    expect(isReceiptTemplate('gss-spendenbestaetigung')).toBe(true);
  });

  it('does not flag other templates', () => {
    expect(isReceiptTemplate('invoice')).toBe(false);
  });
});

describe('assertReceiptTemplateAllowed', () => {
  const codeOf = (fn: () => unknown): string | undefined => {
    try { fn(); } catch (e) { return (e as { code?: string }).code; }
    return undefined;
  };

  it('denies a receipt template to a non-ledger reader', () => {
    expect(codeOf(() => assertReceiptTemplateAllowed('gss-spendenbestaetigung', { registered: true }))).toBe('permission-denied');
    expect(codeOf(() => assertReceiptTemplateAllowed('gss-spendenbestaetigung', undefined))).toBe('permission-denied');
  });

  it('allows a receipt template to a treasurer', () => {
    expect(() => assertReceiptTemplateAllowed('gss-spendenbestaetigung', { treasurer: true })).not.toThrow();
  });

  it('lets other templates and raw-html calls (no templateId) pass for anyone', () => {
    expect(() => assertReceiptTemplateAllowed('some-invoice', undefined)).not.toThrow();
    expect(() => assertReceiptTemplateAllowed(undefined, undefined)).not.toThrow();
  });
});

describe('assertValidTemplateId', () => {
  const codeOf = (fn: () => unknown): string | undefined => {
    try { fn(); } catch (e) { return (e as { code?: string }).code; }
    return undefined;
  };

  it('accepts plain document ids and an absent id', () => {
    expect(() => assertValidTemplateId('gss-spendenbestaetigung')).not.toThrow();
    expect(() => assertValidTemplateId('aB3_x-Y')).not.toThrow();
    expect(() => assertValidTemplateId(undefined)).not.toThrow();
  });

  it('rejects ids Firestore would normalise onto another document', () => {
    for (const id of ['gss-spendenbestaetigung/', '/gss-spendenbestaetigung', 'gss-spendenbestaetigung//', 'a/b', '..', ' gss-spendenbestaetigung']) {
      expect(codeOf(() => assertValidTemplateId(id))).toBe('invalid-argument');
    }
    expect(codeOf(() => assertValidTemplateId(42))).toBe('invalid-argument');
    expect(codeOf(() => assertValidTemplateId('x'.repeat(129)))).toBe('invalid-argument');
  });
});

describe('receiptBooksOf', () => {
  it('names the books of the receipt action', () => {
    expect(receiptBooksOf('gss-spendenbestaetigung')).toEqual(['gss']);
  });

  it('is empty for any other template', () => {
    expect(receiptBooksOf('invoice')).toEqual([]);
  });
});
