import { describe, expect, it } from 'vitest';

import { filterByName, spokenMatches } from './voice.util';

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

describe('filterByName', () => {
  const boats = ['Seventy-Five', 'Sturmwind', 'Zander'];
  const find = (term: string | undefined) => filterByName(boats, (b) => b, term);

  it('finds what is written', () => expect(find('stu')).toEqual(['Sturmwind']));
  it('falls back to the spoken form of a dictated term', () => {
    expect(find('Seventy five.')).toEqual(['Seventy-Five']);
    expect(find('Zander.')).toEqual(['Zander']);
  });
  it('does not mix spoken matches into written ones', () =>
    expect(filterByName(['n:Seventy-Five', 'n:Seventy Five'], (b) => b, 'seventy five')).toEqual(['n:Seventy Five']));
  it('returns everything without a term and nothing for an unknown name', () => {
    expect(find(undefined)).toEqual(boats);
    expect(find('Rialto')).toEqual([]);
  });
});
