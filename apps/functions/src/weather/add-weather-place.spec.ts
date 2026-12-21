import { describe, expect, it } from 'vitest';

import { hasRoomFor, judgeWeatherPlace, withWeatherTag } from './add-weather-place';

const place = { okey: 'k', name: 'Ufenau', latitude: 47.21, longitude: 8.78, tags: '', tenants: ['bka'], isArchived: false };

describe('judgeWeatherPlace', () => {
  it('accepts the tenant\'s own place and asks for the tag', () => {
    expect(judgeWeatherPlace(place, 'bka')).toEqual({ ok: true, addTag: true });
  });
  it('does not tag a place that already carries the weather tag', () => {
    expect(judgeWeatherPlace({ ...place, tags: 'x,@tag.weather' }, 'bka')).toEqual({ ok: true, addTag: false });
  });
  it('accepts a shared place, but tags it only while it has no other tags', () => {
    expect(judgeWeatherPlace({ ...place, tenants: ['system'] }, 'bka')).toEqual({ ok: true, addTag: false });
    expect(judgeWeatherPlace({ ...place, tenants: ['system'], tags: '@tag.harbour' }, 'bka')).toEqual({ ok: true, addTag: false });
  });
  it('refuses a missing or archived place', () => {
    expect(judgeWeatherPlace(undefined, 'bka')).toMatchObject({ ok: false, code: 'not-found' });
    expect(judgeWeatherPlace({ ...place, isArchived: true }, 'bka')).toMatchObject({ ok: false, code: 'not-found' });
  });
  it('refuses another tenant\'s place and a caller without tenant', () => {
    expect(judgeWeatherPlace(place, 'scs')).toMatchObject({ ok: false, code: 'permission-denied' });
    expect(judgeWeatherPlace(place, '')).toMatchObject({ ok: false, code: 'permission-denied' });
  });
  it('refuses an address-register place, whatever its tenant', () => {
    expect(judgeWeatherPlace({ ...place, tenants: ['bka', 'address-register'] }, 'bka').ok).toBe(false);
  });
  it('refuses a place without coordinates', () => {
    expect(judgeWeatherPlace({ ...place, latitude: undefined as unknown as number }, 'bka'))
      .toMatchObject({ ok: false, code: 'failed-precondition' });
  });
});

describe('withWeatherTag', () => {
  it('appends the tag once', () => {
    expect(withWeatherTag('')).toBe('@tag.weather');
    expect(withWeatherTag('a, b')).toBe('a,b,@tag.weather');
    expect(withWeatherTag('a,@tag.weather')).toBe('a,@tag.weather');
  });
});

describe('hasRoomFor', () => {
  const ten = Array.from({ length: 10 }, (_, i) => `p${i}`);
  it('takes a key already on the list or one that fits', () => {
    expect(hasRoomFor(undefined, 'a')).toBe(true);
    expect(hasRoomFor(ten.slice(0, 9), 'a')).toBe(true);
    expect(hasRoomFor(ten, 'p3')).toBe(true);
  });
  it('refuses a new key on a full list', () => {
    expect(hasRoomFor(ten, 'a')).toBe(false);
    expect(hasRoomFor([...ten, 42], 'a')).toBe(false);
  });
});
