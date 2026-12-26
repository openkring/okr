import { describe, expect, it } from 'vitest';

import { accessActions, accessBadges, accessCircleRadius, accessCount, accessDate, accessDevice, accessHintKey, accessPlace, countryName, newestAddresses } from './journal-access-page.util';

describe('accessCircleRadius', () => {
  it('stays between 6 and 22 pixels', () => {
    expect(accessCircleRadius(1, 1)).toBeCloseTo(6);
    expect(accessCircleRadius(1, 5000)).toBe(6);
    expect(accessCircleRadius(5000, 5000)).toBe(22);
    expect(accessCircleRadius(0, 0)).toBe(6);
  });

  it('grows with the square root of the visits', () => {
    expect(accessCircleRadius(4, 4)).toBeCloseTo(12);
    expect(accessCircleRadius(25, 100)).toBeCloseTo(11);
  });
});

describe('newestAddresses', () => {
  const lines = (count: number) => Array.from({ length: count }, (_, i) => i);

  it('shows ten lines and counts the rest', () => {
    expect(newestAddresses(lines(13))).toEqual({ shown: lines(10), more: 3 });
    expect(newestAddresses(lines(11)).more).toBe(1);
  });

  it('shows everything up to ten lines', () => {
    expect(newestAddresses(lines(10))).toEqual({ shown: lines(10), more: 0 });
    expect(newestAddresses([])).toEqual({ shown: [], more: 0 });
  });
});

describe('accessActions', () => {
  it('offers what fits the state of the link', () => {
    expect(accessActions('live')).toEqual(['block', 'newLink']);
    expect(accessActions('blocked')).toEqual(['letIn', 'newLink']);
    expect(accessActions('expired')).toEqual(['newLink']);
    expect(accessActions('none')).toEqual([]);
  });
});

describe('accessBadges', () => {
  const hint = { reason: 'spread', kinds: 3, countries: 2 } as const;

  it('puts the hint first and keeps the state beside it', () => {
    expect(accessBadges({ state: 'blocked', hint })).toEqual(['hint', 'blocked']);
    expect(accessBadges({ state: 'expired', hint })).toEqual(['hint', 'expired']);
    expect(accessBadges({ state: 'live', hint })).toEqual(['hint']);
  });

  it('has none for a live link or no link', () => {
    expect(accessBadges({ state: 'live' })).toEqual([]);
    expect(accessBadges({ state: 'none' })).toEqual([]);
  });
});

describe('accessHintKey', () => {
  it('names the observation', () => {
    expect(accessHintKey({ reason: 'sameTime', kinds: 2, countries: 1 })).toBe('access_hint_same_time');
    expect(accessHintKey({ reason: 'spread', kinds: 3, countries: 3 })).toBe('access_hint_spread');
    expect(accessHintKey({ reason: 'spread', kinds: 3, countries: 1 })).toBe('access_hint_spread_one');
  });

  it('never speaks of 0 countries', () => {
    expect(accessHintKey({ reason: 'spread', kinds: 3, countries: 0 })).toBe('access_hint_spread_one');
  });
});

describe('accessCount', () => {
  it('uses the singular for one only in German', () => {
    expect(accessCount(1, 'Zugriff', 'Zugriffe', 'de')).toBe('1 Zugriff');
    expect(accessCount(0, 'Zugriff', 'Zugriffe', 'de')).toBe('0 Zugriffe');
    expect(accessCount(12, 'Zugriff', 'Zugriffe', 'de')).toBe('12 Zugriffe');
  });

  it('uses the singular for zero too in French', () => {
    expect(accessCount(0, 'visite', 'visites', 'fr')).toBe('0 visite');
    expect(accessCount(1, 'visite', 'visites', 'fr')).toBe('1 visite');
    expect(accessCount(2, 'visite', 'visites', 'fr')).toBe('2 visites');
  });
});

describe('accessDate', () => {
  const iso = new Date(2026, 11, 26, 14, 5).toISOString(); // local time

  it('shows day and time in the language', () => {
    expect(accessDate(iso, 'de')).toBe('26.12.2026, 14:05');
    expect(accessDate(iso, 'en')).toBe('26/12/2026, 14:05');
  });

  it('is empty without a valid date', () => {
    expect(accessDate('', 'de')).toBe('');
    expect(accessDate('x', 'de')).toBe('');
  });
});

describe('countryName and accessPlace', () => {
  it('names the country in the language', () => {
    expect(countryName('CH', 'de')).toBe('Schweiz');
    expect(countryName('CH', 'fr')).toBe('Suisse');
  });

  it('does not throw for an empty or malformed code', () => {
    expect(countryName('', 'de')).toBe('');
    expect(countryName('Schweiz', 'de')).toBe('Schweiz');
  });

  it('shows city and country, the country alone, or nothing', () => {
    expect(accessPlace('Stäfa', 'CH', 'de')).toBe('Stäfa, Schweiz');
    expect(accessPlace('', 'CH', 'de')).toBe('Schweiz');
    expect(accessPlace('Stäfa', '', 'de')).toBe('Stäfa');
    expect(accessPlace('', '', 'de')).toBe('');
  });
});

describe('accessDevice', () => {
  it('names the device by its everyday name', () => {
    expect(accessDevice('iOS', 'Safari', 'unbekannt')).toBe('iPhone · Safari');
    expect(accessDevice('iPadOS', 'Chrome', 'unbekannt')).toBe('iPad · Chrome');
    expect(accessDevice('macOS', 'Firefox', 'unbekannt')).toBe('Mac · Firefox');
    expect(accessDevice('Windows', 'Edge', 'unbekannt')).toBe('Windows · Edge');
  });

  it('says unknown instead of other, once when nothing is known', () => {
    expect(accessDevice('iOS', 'other', 'unbekannt')).toBe('iPhone · unbekannt');
    expect(accessDevice('other', 'Chrome', 'unbekannt')).toBe('unbekannt · Chrome');
    expect(accessDevice('other', 'other', 'unbekannt')).toBe('unbekannt');
    expect(accessDevice('', '', 'unbekannt')).toBe('unbekannt');
  });
});
