import { describe, expect, it } from 'vitest';

import { locationKeysOf } from './location-source';
import type { SectionDoc } from './section-mapper';

const sec = (type: string, properties: Record<string, unknown>) => ({ type, name: 'x', properties }) as unknown as SectionDoc;

describe('locationKeysOf', () => {
  it('reads the zoom location of a zoom hero', () => {
    expect(locationKeysOf(sec('hero', { variant: 'zoom', zoom: { locationKey: 'loc1' } }))).toEqual(['loc1']);
  });
  it('ignores a hero that is not a zoom hero', () => {
    expect(locationKeysOf(sec('hero', { zoom: { locationKey: 'loc1' } }))).toEqual([]);
    expect(locationKeysOf(sec('hero', { variant: 'image', zoom: { locationKey: 'loc1' } }))).toEqual([]);
  });
  it('reads the centre location of a map', () => {
    expect(locationKeysOf(sec('map', { centerLocationKey: ' loc2 ' }))).toEqual(['loc2']);
  });
  it('is empty for unlinked, malformed and other sections', () => {
    expect(locationKeysOf(sec('map', {}))).toEqual([]);
    expect(locationKeysOf(sec('map', { centerLocationKey: 'a/b' }))).toEqual([]);
    expect(locationKeysOf(sec('hero', { variant: 'zoom', zoom: {} }))).toEqual([]);
    expect(locationKeysOf(sec('article', { centerLocationKey: 'loc3' }))).toEqual([]);
    expect(locationKeysOf(undefined)).toEqual([]);
  });
});
