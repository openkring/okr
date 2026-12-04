import { describe, expect, it } from 'vitest';

import { AddressModel } from '@okr/shared-models';

import { shouldMergeOnWrite } from './address-merge.util';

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
