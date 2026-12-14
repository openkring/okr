import { describe, expect, it } from 'vitest';
import { matchPlaces, normalizePlaceText, PlaceIndexEntry } from './place-index.util';

const e = (k: string, n: string, t: PlaceIndexEntry['t'], p: string, a: string[] = []): PlaceIndexEntry => ({ k, n, a, p, t, lat: 47, lng: 8 });

const FIXTURE: PlaceIndexEntry[] = [
  e('1', 'Zürich', 'region', 'Zürich, Switzerland', ['Zurich']),
  e('2', 'Zürich', 'city', 'Zürich, Zürich, Zürich, Switzerland', ['Zuerich', 'Zurich']),
  e('3', 'Küsnacht (ZH)', 'city', 'Küsnacht, Meilen, Zürich, Switzerland'),
  e('4', 'Erlenbach (ZH)', 'city', 'Erlenbach, Meilen, Zürich, Switzerland'),
  e('5', 'Erlenbach (BE)', 'city', 'Erlenbach, Bern, Switzerland'),
  e('6', 'München', 'city', 'München, Bavaria, Germany', ['Munich']),
  e('7', 'Neu Zürich', 'locality', 'Neu Zürich, Zürich, Switzerland'),
  e('8', 'Switzerland', 'country', 'Switzerland'),
];

describe('normalizePlaceText', () => {
  it('folds case, diacritics, ue and removes parentheses and punctuation', () => {
    expect(normalizePlaceText('Zürich')).toBe('zurich');
    expect(normalizePlaceText('Zuerich')).toBe('zurich');
    expect(normalizePlaceText('Küsnacht (ZH)')).toBe('kusnacht');
    expect(normalizePlaceText("St. Gallen-Ost")).toBe('st gallen ost');
  });
});

describe('matchPlaces', () => {
  const names = (term: string) => matchPlaces(FIXTURE, term).map((x) => x.k);

  it.each(['zurich', 'Zuerich', 'zürich'])('finds Zürich first for %s', (t) => {
    const r = matchPlaces(FIXTURE, t);
    expect(r[0].k).toBe('2');
    expect(r.map((x) => x.k)).toEqual(['2', '1', '7']);
  });
  it.each(['kusnacht', 'Küsnacht ZH'])('finds Küsnacht for %s', (t) => {
    expect(names(t)).toEqual(['3']);
  });
  it('finds both Erlenbachs', () => {
    const r = matchPlaces(FIXTURE, 'erlenbach');
    expect(r.map((x) => x.p)).toEqual(['Erlenbach, Bern, Switzerland', 'Erlenbach, Meilen, Zürich, Switzerland']);
  });
  it('matches an alias', () => {
    expect(names('munich')).toEqual(['6']);
  });
  it('returns [] below 2 characters', () => {
    expect(names('e')).toEqual([]);
  });
  it('honours the limit', () => {
    expect(matchPlaces(FIXTURE, 'zu', 1)).toHaveLength(1);
  });
});
