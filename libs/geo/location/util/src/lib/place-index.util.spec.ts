import { describe, expect, it } from 'vitest';
import { matchPlaces, normalizePlaceText, omitKnownPlaces, mergeEnergyOptions, missingIndexKeys, placeHasKey, placeKeyMap, placesForType, PlaceIndexEntry } from './place-index.util';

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
  e('9', 'Łódź', 'city', 'Łódź, Poland'),
  e('10', 'Lueg', 'locality', 'Lueg, Bern, Switzerland'),
  e('11', 'Uetikon', 'city', 'Uetikon, Meilen, Zürich, Switzerland'),
  e('12', 'Neuchâtel', 'city', 'Neuchâtel, Switzerland'),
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
  it('folds letters NFD does not decompose', () => {
    expect(names('lodz')).toEqual(['9']);
  });
  it.each([['Lueg', '10'], ['Uetikon', '11'], ['Neuchâtel', '12']])('%s matches itself by full name and prefix', (n, k) => {
    expect(names(n)).toContain(k);
    expect(names(n.slice(0, 3))).toContain(k);
  });
  it('gives identical results on repeated calls', () => {
    expect(matchPlaces(FIXTURE, 'zurich')).toEqual(matchPlaces(FIXTURE, 'zurich'));
    expect(matchPlaces(FIXTURE, 'Küsnacht ZH')).toEqual(matchPlaces(FIXTURE, 'Küsnacht ZH'));
  });
  it('returns [] below 2 characters', () => {
    expect(names('e')).toEqual([]);
  });
  it('honours the limit', () => {
    expect(matchPlaces(FIXTURE, 'zu', 1)).toHaveLength(1);
  });
});

describe('omitKnownPlaces', () => {
  it('drops hits whose key is already known, keeps order', () => {
    const hits = [e('1', 'A', 'city', 'A'), e('2', 'B', 'city', 'B'), e('3', 'C', 'city', 'C')];
    expect(omitKnownPlaces(hits, [{ okey: '2' }]).map((h) => h.k)).toEqual(['1', '3']);
    expect(omitKnownPlaces(hits, []).length).toBe(3);
  });
});

describe('placesForType', () => {
  const hits = [e('1', 'A', 'city', 'A'), e('2', 'B', 'region', 'B')];
  it('keeps all hits without a type filter or for «all»', () => {
    expect(placesForType(hits, '').length).toBe(2);
    expect(placesForType(hits, 'all').length).toBe(2);
  });
  it('keeps only hits of the requested type, like the tenant chips', () => {
    expect(placesForType(hits, 'logbuch').length).toBe(0);
    expect(placesForType(hits, 'city').map((h) => h.k)).toEqual(['1']);
  });
});

describe('mergeEnergyOptions', () => {
  it('lists tenant cities, then chosen shared, then hits, deduped by okey', () => {
    const out = mergeEnergyOptions(
      [{ okey: 'a', name: 'A' }],
      [{ okey: 'a', name: 'A2' }, { okey: 'b', name: 'B' }],
      [{ okey: 'b', name: 'B2' }, { okey: 'c', name: 'C' }],
    );
    expect(out).toEqual([{ okey: 'a', name: 'A' }, { okey: 'b', name: 'B' }, { okey: 'c', name: 'C' }]);
  });
});

describe('missingIndexKeys', () => {
  it('returns the keys that no index entry covers, deduped', () => {
    const entries = [e('1', 'A', 'city', 'A')];
    expect(missingIndexKeys(['1', '2', '2', '3'], entries)).toEqual(['2', '3']);
    expect(missingIndexKeys([], entries)).toEqual([]);
  });
});

describe('placeHasKey / placeKeyMap (canonical okey `o`, spec 1.229 final review I1)', () => {
  const bern: PlaceIndexEntry = { ...e('bka__bern', 'Bern', 'city', 'Bern, Bern, Switzerland'), o: 'ch-351' };
  const thun = e('ch-942', 'Thun', 'city', 'Thun, Bern, Switzerland');
  it('matches an adopted place by its okey or its canonical okey', () => {
    expect(placeHasKey(bern, 'bka__bern')).toBe(true);
    expect(placeHasKey(bern, 'ch-351')).toBe(true);
    expect(placeHasKey(thun, 'ch-351')).toBe(false);
    expect(placeHasKey(thun, 'ch-942')).toBe(true);
  });
  it('maps both keys to the entry; an okey wins over another entry\'s canonical okey', () => {
    const m = placeKeyMap([bern, thun, { ...e('x', 'X', 'city', 'X'), o: 'ch-942' }]);
    expect(m.get('ch-351')?.k).toBe('bka__bern');
    expect(m.get('bka__bern')?.k).toBe('bka__bern');
    expect(m.get('ch-942')?.k).toBe('ch-942');
  });
});
