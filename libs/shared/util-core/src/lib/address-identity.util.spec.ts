import { describe, expect, it } from 'vitest';

import { addressIdentity, addressValueKey, collectedTenants } from './address-identity.util';

describe('addressIdentity', () => {
  it('ignores a leftover countryCode on an email row', () => {
    expect(addressIdentity({ addressChannel: 'email', email: 'A@B.ch', countryCode: 'CH' })).toBe(
      addressIdentity({ addressChannel: 'email', email: 'a@b.ch' }),
    );
  });
  it('matches phone formats on E.164', () => {
    expect(addressIdentity({ addressChannel: 'phone', phone: '079 123 45 67' })).toBe('phone|+41791234567');
    expect(addressIdentity({ addressChannel: 'phone', phone: '0041 79 123 45 67' })).toBe('phone|+41791234567');
  });
  it('returns undefined for a phone label or fragment', () => {
    expect(addressIdentity({ addressChannel: 'phone', phone: 'Zentrale' })).toBeUndefined();
    expect(addressIdentity({ addressChannel: 'phone', phone: '+41 44' })).toBeUndefined();
  });
  it('normalises web urls', () => {
    expect(addressIdentity({ addressChannel: 'web', url: 'https://www.Example.ch/' })).toBe('web|example.ch');
    expect(addressIdentity({ addressChannel: 'web', url: 'http://example.ch' })).toBe('web|example.ch');
  });
  it('compacts iban and ssn', () => {
    expect(addressIdentity({ addressChannel: 'bankaccount', iban: 'ch93 0076 2011 6238 5295 7' })).toBe('bankaccount|CH9300762011623852957');
    expect(addressIdentity({ addressChannel: 'ssn', ssn: '756.1234.5678.97' })).toBe('ssn|7561234567897');
  });
  it('keys postal by locationKey, else by street snapshot', () => {
    expect(addressIdentity({ addressChannel: 'postal', locationKey: 'L1', streetName: 'x' })).toBe('postal|L1');
    expect(addressIdentity({ addressChannel: 'postal', streetName: 'Frohbergstrasse', streetNumber: '91', zipCode: '8645', countryCode: 'CH' })).toBe(
      addressIdentity({ addressChannel: 'postal', streetName: 'Frohbergstr.', streetNumber: '91', zipCode: '8645', countryCode: 'ch' }),
    );
  });
  it('is undefined for a street-less postal row', () => {
    expect(addressIdentity({ addressChannel: 'postal', countryCode: 'CH' })).toBeUndefined();
    expect(addressIdentity({ addressChannel: 'postal', zipCode: '8645' })).toBeUndefined();
  });
  it('trims dob/dod and ignores whitespace-only', () => {
    expect(addressIdentity({ addressChannel: 'dob', dob: ' 19800101 ' })).toBe('dob|19800101');
    expect(addressIdentity({ addressChannel: 'dod', dod: '  ' })).toBeUndefined();
  });
  it('is undefined for an empty value', () => {
    expect(addressIdentity({ addressChannel: 'email', email: '' })).toBeUndefined();
    expect(addressIdentity(undefined)).toBeUndefined();
  });
});

describe('collectedTenants', () => {
  it('intersects with tenants', () => expect(collectedTenants({ tenants: ['a'], collectedBy: ['a', 'b'] })).toEqual(['a']));
  it('falls back to tenants', () => expect(collectedTenants({ tenants: ['a', 'b'] })).toEqual(['a', 'b']));
});

describe('addressValueKey', () => {
  it('ignores case and whitespace', () => {
    expect(addressValueKey({ addressChannel: 'phone', phone: '12 3' })).toBe(addressValueKey({ addressChannel: 'phone', phone: '123' }));
  });
  it('tells two different identity-less values apart', () => {
    expect(addressValueKey({ addressChannel: 'phone', phone: '123' })).not.toBe(addressValueKey({ addressChannel: 'phone', phone: '124' }));
  });
  it('compares a city-only postal row by zip, city and country', () => {
    const a = { addressChannel: 'postal', zipCode: '8712', city: 'Stäfa', countryCode: 'CH' };
    expect(addressValueKey({ ...a, locationKey: 'L1' })).toBe(addressValueKey(a));
    expect(addressValueKey({ ...a, city: 'Uerikon' })).not.toBe(addressValueKey(a));
  });
  it('includes the channel and never returns an empty key', () => {
    expect(addressValueKey({ addressChannel: 'email' })).toBe('email|' + '|'.repeat(11));
    expect(addressValueKey({ addressChannel: 'email', email: 'x' })).not.toBe(addressValueKey({ addressChannel: 'web', url: 'x' }));
  });
});
