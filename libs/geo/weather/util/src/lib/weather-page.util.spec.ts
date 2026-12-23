import { describe, expect, it } from 'vitest';

import {
  DEFAULT_WEATHER_PAGE_VARIANTS, MAX_WEATHER_PLACES, activeWeatherSegment, defaultWeatherSections, addWeatherPlace, addedWeatherPlaces, uniqueKeys, weatherSegmentKeys,
} from './weather-page.util';

describe('uniqueKeys', () => {
  it('keeps the first-seen order and drops empty and repeated keys', () => {
    expect(uniqueKeys(['a', '', undefined, 'b', 'a'])).toEqual(['a', 'b']);
  });
});

describe('weatherSegmentKeys', () => {
  it('prefers the user\'s own places', () => {
    expect(weatherSegmentKeys(['x', 'y'], ['staefa'])).toEqual(['x', 'y']);
  });
  it('falls back to the places the sections name, once each', () => {
    expect(weatherSegmentKeys([], ['staefa', 'staefa', ''])).toEqual(['staefa']);
    expect(weatherSegmentKeys(undefined, ['staefa'])).toEqual(['staefa']);
  });
  it('is empty when nobody names a place', () => {
    expect(weatherSegmentKeys([], [])).toEqual([]);
  });
});

describe('activeWeatherSegment', () => {
  it('keeps the remembered segment while it exists', () => {
    expect(activeWeatherSegment(['a', 'b'], 'b')).toBe('b');
  });
  it('falls back to the first segment', () => {
    expect(activeWeatherSegment(['a', 'b'], 'gone')).toBe('a');
    expect(activeWeatherSegment(['a'], undefined)).toBe('a');
  });
  it('is empty without segments', () => {
    expect(activeWeatherSegment([], 'a')).toBe('');
  });
});

describe('addWeatherPlace', () => {
  it('appends a new place', () => {
    expect(addWeatherPlace(['a'], 'b')).toEqual(['a', 'b']);
  });
  it('does not add a place twice or an empty key', () => {
    expect(addWeatherPlace(['a'], 'a')).toEqual(['a']);
    expect(addWeatherPlace(['a'], '')).toEqual(['a']);
  });
  it('stops at the cap', () => {
    const full = Array.from({ length: MAX_WEATHER_PLACES }, (_, i) => `k${i}`);
    expect(addWeatherPlace(full, 'new')).toEqual(full);
  });
});

describe('addedWeatherPlaces', () => {
  it('lists the keys that are new, in order', () => {
    expect(addedWeatherPlaces(['a', 'b'], ['b', 'c', 'a', 'd'])).toEqual(['c', 'd']);
  });
});

describe('defaultWeatherSections', () => {
  it('gives one weather section per default variant, without a place of its own', () => {
    const sections = defaultWeatherSections();
    expect(sections.map((s) => s.properties.variant)).toEqual([...DEFAULT_WEATHER_PAGE_VARIANTS]);
    expect(sections.every((s) => s.type === 'weather' && s.properties.locationKey === '')).toBe(true);
    expect(new Set(sections.map((s) => s.okey)).size).toBe(sections.length);
  });
  it('includes the two widgets that show waves and swell', () => {
    expect(DEFAULT_WEATHER_PAGE_VARIANTS).toContain('hourly_detail');
    expect(DEFAULT_WEATHER_PAGE_VARIANTS).toContain('forecast_table');
  });
});
