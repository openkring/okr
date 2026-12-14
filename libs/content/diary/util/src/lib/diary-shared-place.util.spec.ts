import { describe, expect, it } from 'vitest';
import { PlaceHit, PlaceIndexEntry } from '@okr/location-util';

import { sharedPlaceForHit } from './diary-shared-place.util';

const entry = (k: string, n: string, p: string, t: PlaceIndexEntry['t']): PlaceIndexEntry => ({ k, n, a: [], p, t, lat: 47, lng: 8 });
const hit = (over: Partial<PlaceHit>): PlaceHit => ({
  name: '', kind: 'other', typeLabel: '', canton: '', municipality: '', zip: '', lat: 47, lng: 8, ...over,
});

const INDEX: PlaceIndexEntry[] = [
  entry('ch-154', 'Küsnacht', 'Küsnacht, Meilen, Zürich, Switzerland', 'city'),
  entry('ch-1631', 'Glarus Süd', 'Glarus Süd, Glarus, Switzerland', 'city'),
  entry('chl-1631-elm', 'Elm', 'Elm, Glarus Süd, Glarus, Switzerland', 'locality'),
  entry('ch-6007', 'Naters', 'Naters, Brig, Wallis, Switzerland', 'city'),
  entry('ch-1', 'Erlenbach', 'Erlenbach, Meilen, Zürich, Switzerland', 'city'),
  entry('ch-2', 'Erlenbach', 'Erlenbach, Niedersimmental, Bern, Switzerland', 'city'),
];

describe('sharedPlaceForHit', () => {
  it('links a gg25 municipality by its BFS number', () => {
    expect(sharedPlaceForHit(hit({ name: 'Küsnacht ZH', kind: 'municipality', canton: 'ZH', bfsNr: 154 }), INDEX)).toEqual({ link: 'ch-154' });
  });
  it('links an adopted municipality (tenant okey) through its canonical okey instead of creating a duplicate', () => {
    const adopted = [...INDEX, { ...entry('bka__bern', 'Bern', 'Bern, Bern, Switzerland', 'city'), o: 'ch-351' }];
    expect(sharedPlaceForHit(hit({ name: 'Bern BE', kind: 'municipality', canton: 'BE', bfsNr: 351 }), adopted)).toEqual({ link: 'bka__bern' });
    // a place inside it gets the adopted okey as parent
    expect(sharedPlaceForHit(hit({ name: 'Bärengraben', canton: 'BE', municipality: 'Bern' }), adopted)).toEqual({ parentKey: 'bka__bern' });
  });
  it('claims nothing when the municipality is not in the index (empty index: today\'s behaviour)', () => {
    const h = hit({ name: 'Küsnacht ZH', kind: 'municipality', canton: 'ZH', bfsNr: 154 });
    expect(sharedPlaceForHit(h, [])).toEqual({});
    expect(sharedPlaceForHit(hit({ name: 'Belalp', municipality: 'Naters', canton: 'VS' }), [])).toEqual({});
  });
  it('links a gazetteer locality that the index holds under the hit\'s municipality', () => {
    expect(sharedPlaceForHit(hit({ name: 'Elm GL', kind: 'locality', typeLabel: 'Ort', canton: 'GL', municipality: 'Glarus Süd' }), INDEX))
      .toEqual({ link: 'chl-1631-elm' });
  });
  it('does not link a same-named locality under another municipality', () => {
    expect(sharedPlaceForHit(hit({ name: 'Elm GL', kind: 'locality', canton: 'GL', municipality: 'Naters' }), INDEX).link).toBeUndefined();
  });
  it('links no locality without a canton when two of that name exist', () => {
    const twins = [...INDEX, entry('chl-9-elm', 'Elm', 'Elm, Glarus Süd, Bern, Switzerland', 'locality')];
    expect(sharedPlaceForHit(hit({ name: 'Elm', kind: 'locality', canton: '', municipality: 'Glarus Süd' }), twins).link).toBeUndefined();
    expect(sharedPlaceForHit(hit({ name: 'Elm', kind: 'locality', canton: '', municipality: 'Glarus Süd' }), INDEX)).toEqual({ link: 'chl-1631-elm' });
  });
  it('falls back to the municipality as parent when the locality is not in the index', () => {
    expect(sharedPlaceForHit(hit({ name: 'Sulzbach GL', kind: 'locality', canton: 'GL', municipality: 'Glarus Süd' }), INDEX))
      .toEqual({ parentKey: 'ch-1631' });
  });
  it('gives any other hit the city it lies in as parentKey', () => {
    expect(sharedPlaceForHit(hit({ name: 'Belalp VS', kind: 'other', canton: 'VS', municipality: 'Naters' }), INDEX)).toEqual({ parentKey: 'ch-6007' });
  });
  it('tells same-named cities apart by canton, and refuses to guess without one', () => {
    expect(sharedPlaceForHit(hit({ name: 'Bad', canton: 'BE', municipality: 'Erlenbach' }), INDEX)).toEqual({ parentKey: 'ch-2' });
    expect(sharedPlaceForHit(hit({ name: 'Bad', canton: 'ZH', municipality: 'Erlenbach' }), INDEX)).toEqual({ parentKey: 'ch-1' });
    expect(sharedPlaceForHit(hit({ name: 'Bad', canton: '', municipality: 'Erlenbach' }), INDEX)).toEqual({});
  });
  it('claims nothing for a hit without municipality (a zip, an address, a lake)', () => {
    expect(sharedPlaceForHit(hit({ name: '8700 Küsnacht', kind: 'zip', zip: '8700' }), INDEX)).toEqual({});
  });
});
