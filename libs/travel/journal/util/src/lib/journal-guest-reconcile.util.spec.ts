import { describe, expect, it } from 'vitest';

import { DEFAULT_LABEL } from '@okr/shared-constants';

import { guestLinksWithoutRow, heldGuestLink, reconciledGuest, splitGuestLinksWithoutRow } from './journal-guest-reconcile.util';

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

describe('heldGuestLink', () => {
  const blocked = { personKey: 'anna', revokedAt: '2027-01-01T00:00:00.000Z' };
  const open = { personKey: 'anna', revokedAt: '' };

  it('no link at all', () => {
    expect(heldGuestLink([], 'anna')).toEqual({ state: 'none' });
    expect(heldGuestLink([{ personKey: 'ben', revokedAt: '' }], 'anna')).toEqual({ state: 'none' });
  });

  it('blocked when every link of the person is blocked', () => {
    expect(heldGuestLink([blocked, { ...blocked }, { personKey: 'ben' }], 'anna')).toEqual({ state: 'blocked' });
  });

  it('the link that is not blocked, wherever it stands', () => {
    expect(heldGuestLink([blocked, open], 'anna')).toEqual({ state: 'open', link: open });
    expect(heldGuestLink([open, blocked], 'anna').link).toBe(open);
    expect(heldGuestLink([{ personKey: 'anna' }], 'anna').state).toBe('open');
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

describe('splitGuestLinksWithoutRow', () => {
  const links = [
    { personKey: 'anna', revokedAt: '', url: 'u-anna' },
    { personKey: 'ben', revokedAt: '', url: 'u-ben' },
    { personKey: 'cleo', revokedAt: '2027-01-01T00:00:00Z', url: 'u-cleo' },
    { personKey: 'dora', revokedAt: '', url: 'u-dora' },
  ];

  it('writes only the links of this session\'s own invites; every other missing link is a row only', () => {
    expect(splitGuestLinksWithoutRow(links, ['dora'], new Set(['u-ben']))).toEqual({
      write: [{ personKey: 'ben', url: 'u-ben' }], show: ['anna'],
    });
  });

  it('a stale view never writes: nothing invited here means rows only', () => {
    expect(splitGuestLinksWithoutRow(links, [], new Set())).toEqual({ write: [], show: ['anna', 'ben', 'dora'] });
  });

  it('a revoked link is neither written nor shown, even when invited here', () => {
    expect(splitGuestLinksWithoutRow(links, ['anna', 'ben', 'dora'], new Set(['u-cleo']))).toEqual({ write: [], show: [] });
  });
});

describe('reconciledGuest label', () => {
  it('uses DEFAULT_LABEL', () => {
    expect(reconciledGuest('anna', { firstName: 'Anna', lastName: 'Muster' }, undefined, 'Gast').label).toBe(DEFAULT_LABEL);
  });
});
