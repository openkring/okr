import { describe, expect, it } from 'vitest';

import {
  WEATHER_TAG, buildWeatherDocs, hasWeatherTag, hoursSince, isWeatherLocation, localStoreDate, optNum, weatherLocationsOf,
  weatherTenantChunks,
} from './weather.util';
import fixture from './open-meteo.fixture.json';

/**
 * The fixture is a real Open-Meteo response for Stäfa (47.2410, 8.7210), captured
 * 2026-08-30 and trimmed to 3 days / 72 hours. It exists because every field name in
 * `weather.util.ts` is an assumption about someone else's API — and a wrong name there
 * yields a silent zero, not an error.
 */
const location = {
  okey: 'loc1', name: 'Stäfa', latitude: 47.241, longitude: 8.721,
  tags: 'weather', tenants: ['scs'],
};

// 2026-08-30 14:30 local — the fixture's first day
const now = new Date(2026, 7, 30, 14, 30, 0);

describe('buildWeatherDocs — against a real provider response', () => {
  const docs = buildWeatherDocs(location, fixture as never, now);

  it('produces one document per day', () => {
    expect(docs).toHaveLength(3);
    expect(docs.map((d) => d['date'])).toEqual(['20260830', '20260831', '20260901']);
  });

  it('keys each document by location and StoreDate', () => {
    expect(docs[0]['okey']).toBe('loc1-20260830');
  });

  it('carries the location tenants so the tenant query can find it', () => {
    expect(docs[0]['tenants']).toEqual(['scs']);
  });

  it('reads the daily values rather than defaulting them to zero', () => {
    // The whole point of the fixture: a renamed provider field would zero these silently.
    const daily = docs[0]['daily'] as Record<string, number>;
    expect(daily['tempMin']).toBeGreaterThan(-50);
    expect(daily['tempMax']).toBeGreaterThan(daily['tempMin']);
    expect(daily['tempMax']).toBeLessThan(50);
    expect(daily['gustsMax']).toBeGreaterThan(0);
    expect(daily['sunshineMinutes']).toBeGreaterThan(0);
    // sunshine arrives in SECONDS per day; 46800 s must become 780 min, not 46800
    expect(daily['sunshineMinutes']).toBeLessThanOrEqual(24 * 60);
  });

  it('extracts sunrise and sunset as a plain time, not an ISO stamp', () => {
    const daily = docs[0]['daily'] as Record<string, string>;
    expect(daily['sunrise']).toMatch(/^\d{2}:\d{2}$/);
    expect(daily['sunset']).toMatch(/^\d{2}:\d{2}$/);
  });

  it('buckets each hour into its own day, 24 per day', () => {
    docs.forEach((doc) => {
      expect((doc['hourly'] as unknown[]).length).toBe(24);
    });
  });

  it('keeps the hours in order and starts each day at midnight', () => {
    const hours = docs[0]['hourly'] as { time: string }[];
    expect(hours[0].time).toBe('00:00');
    expect(hours[23].time).toBe('23:00');
  });

  it('converts hourly sunshine seconds to minutes within the hour', () => {
    const hours = docs[0]['hourly'] as { sunshineMinutes: number }[];
    hours.forEach((h) => expect(h.sunshineMinutes).toBeLessThanOrEqual(60));
    expect(hours.some((h) => h.sunshineMinutes > 0)).toBe(true);
  });

  it('marks day and night from is_day rather than guessing from the clock', () => {
    const hours = docs[0]['hourly'] as { time: string; isDay: boolean }[];
    expect(hours.find((h) => h.time === '03:00')?.isDay).toBe(false);
    expect(hours.find((h) => h.time === '12:00')?.isDay).toBe(true);
  });

  it('flags today and the future as forecast', () => {
    expect(docs.map((d) => d['isForecast'])).toEqual([true, true, true]);
  });

  it('freezes a day that has passed — this IS the archiving mechanism', () => {
    // Same payload, read a week later: every day is now history.
    const later = buildWeatherDocs(location, fixture as never, new Date(2026, 8, 8));
    expect(later.map((d) => d['isForecast'])).toEqual([false, false, false]);
  });

  it('treats today as forecast right up to midnight, not from noon', () => {
    const lateToday = buildWeatherDocs(location, fixture as never, new Date(2026, 7, 30, 23, 59));
    expect(lateToday[0]['isForecast']).toBe(true);
  });
});

describe('hoursSince', () => {
  // 12:00 UTC = 14:00 Zurich in summer
  const now = new Date('2026-08-30T12:00:00Z');

  it('measures the gap to a StoreDateTime in the same wall-clock frame', () => {
    expect(hoursSince('20260830100000', now)).toBeCloseTo(4, 5);
  });

  it('is not thrown off by the host running in UTC', () => {
    // The stamp is Zurich wall clock; so is `now` once formatted. A naive parse would have
    // read the stamp as UTC and reported 2 hours too many.
    expect(hoursSince('20260830140000', now)).toBeCloseTo(0, 5);
  });

  it('returns Infinity for a missing or truncated stamp — "fetch now", never "skip forever"', () => {
    expect(hoursSince(undefined, now)).toBe(Number.POSITIVE_INFINITY);
    expect(hoursSince('', now)).toBe(Number.POSITIVE_INFINITY);
    expect(hoursSince('2026', now)).toBe(Number.POSITIVE_INFINITY);
  });

  it('returns Infinity for an unparsable stamp rather than a NaN that compares false', () => {
    // NaN < interval is false, which would silently skip the location on every run.
    expect(hoursSince('xxxxxxxxxxxxxx', now)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('isWeatherLocation', () => {
  it('takes a weather-tagged club location', () => {
    expect(isWeatherLocation({ tags: '@tag.weather', tenants: ['scs'] })).toBe(true);
  });

  it('never takes an address-register location, even when tagged (spec 1.164)', () => {
    expect(isWeatherLocation({ tags: '@tag.weather', tenants: ['address-register'] })).toBe(false);
  });

  it('skips an untagged location', () => {
    expect(isWeatherLocation({ tags: '', tenants: ['scs'] })).toBe(false);
  });
});

describe('hasWeatherTag', () => {
  it('matches the i18n KEY, not the bare word', () => {
    // The live tag definition for `location` is
    // "@tag.important, @tag.review, @tag.selectable, @tag.test, @tag.weather".
    // Matching 'weather' found nothing and the run logged "no locations" while exiting 0 —
    // pinning the exact stored token is the whole point of this test.
    expect(WEATHER_TAG).toBe('@tag.weather');
    expect(hasWeatherTag('@tag.weather')).toBe(true);
    expect(hasWeatherTag('weather')).toBe(false);
  });

  it('finds the tag among others, whatever the spacing', () => {
    expect(hasWeatherTag('@tag.important,@tag.weather')).toBe(true);
    expect(hasWeatherTag('@tag.important, @tag.weather, @tag.test')).toBe(true);
    expect(hasWeatherTag('  @tag.weather  ')).toBe(true);
  });

  it('does not match a tag that merely contains the name', () => {
    expect(hasWeatherTag('@tag.weathervane')).toBe(false);
    expect(hasWeatherTag('@tag.notweather')).toBe(false);
  });

  it('handles an empty or missing tags field', () => {
    expect(hasWeatherTag('')).toBe(false);
    expect(hasWeatherTag(undefined)).toBe(false);
  });
});

describe('weatherTenantChunks (spec 1.229 §10)', () => {
  it('never reads the system tenant in bulk and dedupes', () => {
    expect(weatherTenantChunks(['scs', 'system', 'bka', 'scs', ''])).toEqual([['bka', 'scs']]);
  });

  it('splits into chunks of at most 30 (array-contains-any limit)', () => {
    const ids = Array.from({ length: 31 }, (_, i) => `t${String(i).padStart(2, '0')}`);
    const chunks = weatherTenantChunks(ids);
    expect(chunks.map((c) => c.length)).toEqual([30, 1]);
  });
});

describe('weatherLocationsOf', () => {
  const loc = (okey: string, extra: Record<string, unknown> = {}) => ({
    okey, name: okey, latitude: 47, longitude: 8, tags: '@tag.weather', tenants: ['bka'], ...extra,
  });

  it('merges the tenant and the tag query, keeps an adopted shared place tagged @tag.weather once', () => {
    const shared = loc('bka__staefa', { tenants: ['system'] });
    const out = weatherLocationsOf([[loc('scs-home'), shared], [shared]]);
    expect(out.map((l) => l.okey)).toEqual(['scs-home', 'bka__staefa']);
  });

  it('drops archived, untagged, register and coordinate-less locations', () => {
    const out = weatherLocationsOf([[
      loc('a', { isArchived: true }), loc('b', { tags: '@tag.diary' }), loc('c', { tenants: ['address-register'] }),
      loc('d', { latitude: undefined }), loc('e', { tags: '@tag.diary, @tag.weather' }),
    ]]);
    expect(out.map((l) => l.okey)).toEqual(['e']);
  });
});

describe('localStoreDate', () => {
  // 2026-12-21 01:30 UTC = 02:30 in Zurich, still 2026-12-20 22:30 in Ushuaia (UTC-3)
  const instant = new Date(Date.UTC(2026, 11, 21, 1, 30));

  it("dates by the location's offset, not by Zurich", () => {
    expect(localStoreDate(instant, -3 * 3600)).toBe('20261220');
    expect(localStoreDate(instant, 13 * 3600)).toBe('20261221');
  });

  it('falls back to Zurich without an offset (legacy response)', () => {
    expect(localStoreDate(instant)).toBe('20261221');
  });
});

describe('optNum', () => {
  it('keeps real numbers, including 0', () => {
    expect(optNum(0)).toBe(0);
    expect(optNum(2.24)).toBe(2.24);
    expect(optNum('7.5')).toBe(7.5);
  });

  it('turns null, missing and garbage into undefined — never into a flat-calm 0', () => {
    expect(optNum(null)).toBeUndefined();
    expect(optNum(undefined)).toBeUndefined();
    expect(optNum('')).toBeUndefined();
    expect(optNum('n/a')).toBeUndefined();
  });
});

describe('buildWeatherDocs — sea state and time zone', () => {
  const drake = { okey: 'drake', name: 'Drake', latitude: -58, longitude: -64, tags: WEATHER_TAG, tenants: ['bkg'] };
  const hours = ['2026-12-21T00:00', '2026-12-21T01:00'];
  const data = {
    timezone: 'Etc/GMT+4', utc_offset_seconds: -14400,
    daily: { time: ['2026-12-21'], weather_code: [3] },
    hourly: { time: hours, weather_code: [3, 3] },
  };
  const marine = {
    daily: { time: ['2026-12-21'], wave_height_max: [4.28], wave_direction_dominant: [264], wave_period_max: [10.5], swell_wave_height_max: [4.16] },
    // the second hour first, to prove the join is by time and not by index
    hourly: {
      time: [hours[1], hours[0]], wave_height: [2.3, 2.24], wave_direction: [241, 240],
      wave_period: [7.9, 7.85], swell_wave_height: [2.0, 1.96], swell_wave_period: [7.2, 7.15],
    },
  };
  // 2026-12-21 03:30 UTC = 23:30 on the 20th at sea (UTC-4)
  const now = new Date(Date.UTC(2026, 11, 21, 3, 30));

  it('stores the resolved zone and offset', () => {
    const [doc] = buildWeatherDocs(drake, data as never, now, marine as never);
    expect(doc['timezone']).toBe('Etc/GMT+4');
    expect(doc['utcOffsetSeconds']).toBe(-14400);
  });

  it('joins the marine series to the hours by local time', () => {
    const [doc] = buildWeatherDocs(drake, data as never, now, marine as never);
    const [h0, h1] = doc['hourly'] as Record<string, unknown>[];
    expect(h0).toMatchObject({ waveHeight: 2.24, waveDirection: 240, wavePeriod: 7.85, swellHeight: 1.96, swellPeriod: 7.15 });
    expect(h1).toMatchObject({ waveHeight: 2.3, swellHeight: 2.0 });
    expect(doc['daily']).toMatchObject({ waveHeightMax: 4.28, waveDirection: 264, wavePeriodMax: 10.5, swellHeightMax: 4.16 });
  });

  it('writes no wave keys inland, where the API answers null', () => {
    const inland = {
      daily: { time: ['2026-12-21'], wave_height_max: [null] },
      hourly: { time: hours, wave_height: [null, null] },
    };
    const [doc] = buildWeatherDocs(drake, data as never, now, inland as never);
    expect(doc['daily']).not.toHaveProperty('waveHeightMax');
    expect((doc['hourly'] as Record<string, unknown>[])[0]).not.toHaveProperty('waveHeight');
  });

  it('writes no wave keys without a marine response', () => {
    const [doc] = buildWeatherDocs(drake, data as never, now);
    expect(doc['daily']).not.toHaveProperty('waveHeightMax');
  });

  it("decides forecast vs. archive by the location's today", () => {
    // 03:30 UTC is 23:30 on the 20th at sea: the 21st is still tomorrow there, so a forecast
    const [doc] = buildWeatherDocs(drake, data as never, now);
    expect(doc['isForecast']).toBe(true);
    // two days later at sea, the 21st has passed
    const [later] = buildWeatherDocs(drake, data as never, new Date(Date.UTC(2026, 11, 23, 12)));
    expect(later['isForecast']).toBe(false);
  });
});
