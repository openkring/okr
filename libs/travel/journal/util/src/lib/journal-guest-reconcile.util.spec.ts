import { describe, expect, it } from 'vitest';

import { guestLinksWithoutRow, reconciledGuest } from './journal-guest-reconcile.util';

describe('guestLinksWithoutRow', () => {
  it('lists the live links whose person is not on the guest list', () => {
    const links = [{ personKey: 'anna', revokedAt: '' }, { personKey: 'ben', revokedAt: '' }, { personKey: 'cleo', revokedAt: '' }];
    expect(guestLinksWithoutRow(links, ['ben'])).toEqual(['anna', 'cleo']);
  });

  it('a revoked link is never brought back', () => {
    expect(guestLinksWithoutRow([{ personKey: 'anna', revokedAt: '2027-01-01T00:00:00Z' }], [])).toEqual([]);
  });

  it('nothing to add when every live link has a row; each person once', () => {
    expect(guestLinksWithoutRow([{ personKey: 'anna', revokedAt: '' }], ['anna'])).toEqual([]);
    expect(guestLinksWithoutRow([{ personKey: 'anna', revokedAt: '' }, { personKey: 'anna', revokedAt: '' }], [])).toEqual(['anna']);
    expect(guestLinksWithoutRow([{ personKey: '', revokedAt: '' }], [])).toEqual([]);
  });
});

describe('reconciledGuest', () => {
  it('prefers the name typed in this session', () => {
    const g = reconciledGuest('anna', { firstName: 'Anna', lastName: 'Muster' }, { firstName: 'Anne', lastName: 'M.' }, 'Gast');
    expect(g).toMatchObject({ key: 'anna', name1: 'Anna', name2: 'Muster', modelType: 'person' });
  });

  it('then a person the client knows, then the placeholder', () => {
    expect(reconciledGuest('anna', undefined, { firstName: 'Anne', lastName: 'Meier' }, 'Gast')).toMatchObject({ name1: 'Anne', name2: 'Meier' });
    expect(reconciledGuest('anna', undefined, undefined, 'Gast')).toMatchObject({ key: 'anna', name1: '', name2: 'Gast' });
    expect(reconciledGuest('anna', undefined, { firstName: '', lastName: '' }, 'Gast')).toMatchObject({ name1: '', name2: 'Gast' });
  });
});
