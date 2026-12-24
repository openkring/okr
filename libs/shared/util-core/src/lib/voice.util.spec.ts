import { describe, expect, it } from 'vitest';
import { speechLocale, spokenMatches, toSpokenTerm } from './voice.util';

describe('speechLocale', () => {
  it('uses the Swiss form of the national languages and keeps the others', () => {
    expect(speechLocale('de')).toBe('de-CH');
    expect(speechLocale('fr')).toBe('fr-CH');
    expect(speechLocale('it-IT')).toBe('it-CH');
    expect(speechLocale('en')).toBe('en');
    expect(speechLocale('')).toBe('de-CH');
    expect(speechLocale(undefined)).toBe('de-CH');
  });
});

describe('toSpokenTerm', () => {
  it('drops the punctuation at the end only', () => {
    expect(toSpokenTerm(' Bruno. ')).toBe('Bruno');
    expect(toSpokenTerm('St. Gallen?')).toBe('St. Gallen');
    expect(toSpokenTerm(undefined)).toBe('');
  });
});

describe('spokenMatches', () => {
  it('ignores hyphens, accents and word breaks', () => {
    expect(spokenMatches('n:Seventy-Five', 'seventy five')).toBe(true);
    expect(spokenMatches('n:Sturmwind', 'Sturm Wind')).toBe(true);
    expect(spokenMatches('n:Müller-Meier fn:René', 'rene müller meier')).toBe(true);
  });
  it('finds the words in any order, and needs all of them', () => {
    expect(spokenMatches('n:Pfeiffer z:8712 fn:Kurt', 'Kurt Pfeiffer')).toBe(true);
    expect(spokenMatches('n:Pfeiffer z:8712 fn:Kurt', 'Kurt Meier')).toBe(false);
  });
  it('matches everything without a term, and nothing without a name', () => {
    expect(spokenMatches('n:Zander', '')).toBe(true);
    expect(spokenMatches(undefined as unknown as string, 'zander')).toBe(false);
  });
});
