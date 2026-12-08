import { describe, expect, it } from 'vitest';

import { hasAdminRole, isLedgerReaderRoles, isReceiptTemplate } from './resolve-admin';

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
