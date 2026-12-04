import { describe, expect, it } from 'vitest';

import { AddressModel } from '@okr/shared-models';

import { hasAllowedTenant, restrictMergePatch, shouldMergeOnWrite } from './address-merge.util';

function addr(overrides: Partial<AddressModel> = {}): AddressModel {
  return Object.assign(new AddressModel('scs'), {
    parentKey: 'person.p1',
    addressChannel: 'email',
    email: 'a@b.ch',
    ...overrides,
  });
}

describe('shouldMergeOnWrite', () => {
  it('is true on create', () => {
    expect(shouldMergeOnWrite(undefined, addr())).toBe(true);
  });
  it('is false on delete', () => {
    expect(shouldMergeOnWrite(addr(), undefined)).toBe(false);
  });
  it('is false on a change that keeps the identity', () => {
    expect(shouldMergeOnWrite(addr(), addr({ isFavorite: true }))).toBe(false);
  });
  it('is true when the value changes', () => {
    expect(shouldMergeOnWrite(addr(), addr({ email: 'c@d.ch' }))).toBe(true);
  });
  it('is true when un-archiving', () => {
    expect(shouldMergeOnWrite(addr({ isArchived: true }), addr())).toBe(true);
  });
  it('is false when archiving', () => {
    expect(shouldMergeOnWrite(addr(), addr({ isArchived: true }))).toBe(false);
  });
  it('is false for postal', () => {
    const p = addr({ addressChannel: 'postal', streetName: 'Seestrasse', streetNumber: '1', zipCode: '8712', city: 'Stäfa' });
    expect(shouldMergeOnWrite(undefined, p)).toBe(false);
  });
  it('is false for an unparseable phone', () => {
    expect(shouldMergeOnWrite(undefined, addr({ addressChannel: 'phone', email: '', phone: 'abc' }))).toBe(false);
  });
  it('is false without a parentKey', () => {
    expect(shouldMergeOnWrite(undefined, addr({ parentKey: '' }))).toBe(false);
  });
});

describe('restrictMergePatch', () => {
  const patch = { tenants: ['x', 'y'], collectedBy: ['x', 'y'] } as Parameters<typeof restrictMergePatch>[0];

  it('drops a tenant the parent does not have', () => {
    const r = restrictMergePatch(patch, { tenants: ['y'], collectedBy: ['y'] }, ['y']);
    expect(r.tenants).toEqual(['y']);
    expect(r.collectedBy).toEqual(['y']);
  });
  it('adds an allowed tenant', () => {
    const r = restrictMergePatch(patch, { tenants: ['y'], collectedBy: ['y'] }, ['x', 'y']);
    expect(r.tenants).toEqual(['x', 'y']);
  });
  it('never removes the survivor tenants, and falls back to tenants for collectedBy', () => {
    const r = restrictMergePatch({ tenants: [], collectedBy: [] } as unknown as typeof patch, { tenants: ['y', 'z'] }, ['y']);
    expect(r.tenants).toEqual(['y', 'z']);
    expect(r.collectedBy).toEqual(['y', 'z']);
  });
});

describe('hasAllowedTenant', () => {
  it('is false when the row has no tenant of the parent (no merge)', () => {
    expect(hasAllowedTenant({ tenants: ['x'] }, ['y'])).toBe(false);
  });
  it('is false when the row also names a foreign tenant', () => {
    expect(hasAllowedTenant({ tenants: ['x', 'y'] }, ['y'])).toBe(false);
  });
  it('is false for empty tenants', () => {
    expect(hasAllowedTenant({ tenants: [] }, ['y'])).toBe(false);
  });
  it('is true when all tenants belong to the parent', () => {
    expect(hasAllowedTenant({ tenants: ['y'] }, ['y', 'z'])).toBe(true);
  });
});
