import { describe, expect, it } from 'vitest';
import { UhuHelperModel } from '@okr/shared-models';
import {
  applyClubVisibility, defaultDisplayName, getRatingSummary, helperDocId, isUhuEnabled, newHelperProfile, normalizeHelper, sortHelpers, uhuRatingScope,
} from './uhu-helper.util';

const h = (patch: Partial<UhuHelperModel> = {}): UhuHelperModel => normalizeHelper({ displayName: 'A', ...patch });

describe('uhu-helper.util', () => {
  it('isUhuEnabled', () => {
    expect(isUhuEnabled(undefined)).toBe(true);
    expect(isUhuEnabled(['cms'])).toBe(false);
    expect(isUhuEnabled(['uhu'])).toBe(true);
  });
  it('helperDocId', () => {
    expect(helperDocId('2ls', 'p1', 'scs')).toBe('scs.p1');
    expect(helperDocId('1ls', 'p1', 'scs')).toBe('p1');
  });
  it('defaultDisplayName', () => {
    expect(defaultDisplayName('Bruno', 'Kaiser')).toBe('Bruno K.');
    expect(defaultDisplayName('Bruno', '')).toBe('Bruno');
    expect(defaultDisplayName(' Bruno ', ' kaiser')).toBe('Bruno K.');
  });
  it('normalizeHelper fills defaults and keeps tenants as given', () => {
    const n = normalizeHelper({});
    expect(n.channels).toEqual(['chat']);
    expect(n.thanksCount).toBe(0);
    expect(normalizeHelper({ tenants: ['scs'], level: '2ls' }).tenants).toEqual(['scs']);
  });
  it('normalizeHelper drops compensation for 2ls only', () => {
    const compensation = { kind: 'hour' as const, amount: 3000, currency: 'CHF' as const };
    expect(normalizeHelper({ level: '2ls', compensation }).compensation).toBeUndefined();
    expect(normalizeHelper({ level: '1ls', compensation }).compensation).toEqual(compensation);
  });
  it('sortHelpers', () => {
    const match = h({ displayName: 'M', topicKeys: ['t1'], languages: ['de'], thanksCount: 1 });
    const other = h({ displayName: 'O', topicKeys: ['t2'], languages: ['de'], thanksCount: 9 });
    const paused = h({ displayName: 'P', topicKeys: ['t1'], isPaused: true, thanksCount: 99 });
    expect(sortHelpers([other, paused, match], 't1', 'de').map((x) => x.displayName)).toEqual(['M', 'O']);
  });
  it('sortHelpers: thanks desc, then name, never compensation', () => {
    const comp = { kind: 'flat' as const, amount: 1, currency: 'CHF' as const };
    const a = h({ displayName: 'B', thanksCount: 2, compensation: comp });
    const b = h({ displayName: 'A', thanksCount: 2 });
    const c = h({ displayName: 'C', thanksCount: 5 });
    expect(sortHelpers([a, b, c], '', 'de').map((x) => x.displayName)).toEqual(['C', 'A', 'B']);
  });
  it('getRatingSummary', () => {
    expect(getRatingSummary(h({ ratingCount: 2, ratingSum: 10 })).visible).toBe(false);
    expect(getRatingSummary(h({ ratingCount: 3, ratingSum: 14 }))).toEqual({ visible: true, average: 4.7, count: 3 });
    expect(getRatingSummary(h()).average).toBe(0);
  });
});

describe('newHelperProfile (final review item 3)', () => {
  const offer = h({
    level: '2ls', tenants: ['scs'], personKey: 'p1', displayName: 'Bruno K.', intro: 'Hallo', topicKeys: ['cms'], languages: ['de', 'fr'],
    channels: ['chat', 'call'], availability: 'abends', isDefault2ls: true, isArchived: true, isPaused: true, thanksCount: 4,
    ratingCount: 3, ratingSum: 12, conductAcceptedAt: '20261201120000', createdAt: '20261201120000', homeTenant: 'scs', homeTenantName: 'Seeclub',
  });

  it('builds a fresh 1LS profile from the 2LS offer, never carrying the admin flag, counters or state', () => {
    const p = newHelperProfile('1ls', 'p1', 'scs', 'Bruno K.', offer);
    expect(p.level).toBe('1ls');
    expect(p.tenants).toEqual(['uhu']);
    expect(p.personKey).toBe('p1');
    expect(p.intro).toBe('Hallo');
    expect(p.topicKeys).toEqual(['cms']);
    expect(p.languages).toEqual(['de', 'fr']);
    expect(p.channels).toEqual(['chat', 'call']);
    expect(p.availability).toBe('abends');
    expect(p.isDefault2ls).toBe(false);
    expect(p.isArchived).toBe(false);
    expect(p.isPaused).toBe(false);
    expect([p.thanksCount, p.ratingCount, p.ratingSum]).toEqual([0, 0, 0]);
    expect(p.conductAcceptedAt).toBe(''); // the UHU rules are accepted for the shared scope
    expect(p.createdAt).toBe('');
    expect(p.showClub).toBe(false);
    expect(p.homeTenant).toBe('');
    expect(p.homeTenantName).toBe('');
  });

  it('builds a 2LS opt-in in the own club for a member', () => {
    const p = newHelperProfile('2ls', 'p1', 'scs', 'Bruno K.');
    expect(p.level).toBe('2ls');
    expect(p.tenants).toEqual(['scs']);
    expect(p.displayName).toBe('Bruno K.');
    expect(p.homeTenant).toBe('scs');
    expect(p.isDefault2ls).toBe(false);
  });

  it('does not share arrays with the template', () => {
    const p = newHelperProfile('1ls', 'p1', 'scs', 'B.', offer);
    p.topicKeys.push('x');
    expect(offer.topicKeys).toEqual(['cms']);
  });
});

describe('applyClubVisibility (final review item 2)', () => {
  it('clears the club of a 1LS profile unless showClub', () => {
    const p = applyClubVisibility(h({ level: '1ls', homeTenant: 'scs', homeTenantName: 'Seeclub', showClub: false }), 'scs', 'Seeclub');
    expect(p.homeTenant).toBe('');
    expect(p.homeTenantName).toBe('');
  });
  it('sets the own club on a 1LS profile with showClub', () => {
    const p = applyClubVisibility(h({ level: '1ls', showClub: true }), 'scs', 'Seeclub Stäfa');
    expect(p.homeTenant).toBe('scs');
    expect(p.homeTenantName).toBe('Seeclub Stäfa');
  });
  it('keeps the stored name when the club name is not known yet', () => {
    const p = applyClubVisibility(h({ level: '1ls', showClub: true, homeTenantName: 'Seeclub' }), 'scs', '');
    expect(p.homeTenantName).toBe('Seeclub');
  });
  it('keeps the club on a 2LS profile (a plain tenant document)', () => {
    const p = applyClubVisibility(h({ level: '2ls', showClub: false }), 'scs', 'Seeclub');
    expect(p.homeTenant).toBe('scs');
    expect(p.homeTenantName).toBe('Seeclub');
  });
});

describe('uhuRatingScope (final review item 1)', () => {
  it('publishes a 1LS rating in the shared scope and a 2LS rating inside its club', () => {
    expect(uhuRatingScope('1ls', 'scs')).toEqual(['uhu']);
    expect(uhuRatingScope('2ls', 'scs')).toEqual(['scs']);
  });
  it('never publishes a 2LS rating without a club into the shared scope', () => {
    expect(() => uhuRatingScope('2ls', '')).toThrow();
  });
});
