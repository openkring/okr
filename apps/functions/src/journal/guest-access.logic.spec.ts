import { describe, expect, it } from 'vitest';
import { AvatarInfo, JournalGuestStats, JournalGuestVisit, JournalVisitPlace } from '@okr/shared-models';

import { AccessInput, accessHint, buildGuestAccess } from './guest-access.logic';

const BASE = Date.parse('2027-01-10T10:00:00.000Z');
const at = (minutes: number): string => new Date(BASE + minutes * 60_000).toISOString();
const HOUR = 60;
const DAY = 24 * HOUR;

const ZURICH: JournalVisitPlace = { city: 'Zürich', country: 'CH', latitude: 47.3769, longitude: 8.5417 };
const BERN: JournalVisitPlace = { city: 'Bern', country: 'CH', latitude: 46.948, longitude: 7.4474 };
const GENF: JournalVisitPlace = { city: 'Genf', country: 'CH', latitude: 46.2044, longitude: 6.1432 };
const BERLIN: JournalVisitPlace = { city: 'Berlin', country: 'DE', latitude: 52.52, longitude: 13.405 };

/** What the database gives when it knows only the country: its centre, without a city. */
const GERMANY: JournalVisitPlace = { city: '', country: 'DE', latitude: 51.1657, longitude: 10.4515 };

const visit = (extra: Partial<JournalGuestVisit> = {}): JournalGuestVisit => ({
  personKey: 'anna', startedAt: at(0), lastAt: at(0), ip: '203.0.113.5', deviceId: 'd1', os: 'iOS', browser: 'Safari', footprintKeys: [], place: ZURICH, ...extra,
});
/** A visit of ten minutes that starts `minutes` after BASE. */
const from = (minutes: number, extra: Partial<JournalGuestVisit> = {}): JournalGuestVisit =>
  visit({ startedAt: at(minutes), lastAt: at(minutes + 10), ...extra });

/** Three kinds of device, days apart: Zürich, Zürich, then `third`. */
const threeKinds = (third: JournalVisitPlace): JournalGuestVisit[] => [
  from(0),
  from(2 * DAY, { deviceId: 'd2', os: 'Windows', browser: 'Edge' }),
  from(4 * DAY, { deviceId: 'd3', os: 'Android', browser: 'Chrome', place: third }),
];

describe('accessHint', () => {
  it('two devices in Zürich and Berlin, 2 hours apart', () => {
    const visits = [from(0), from(10 + 2 * HOUR, { deviceId: 'd2', place: BERLIN })];
    expect(accessHint(visits)).toEqual({ reason: 'sameTime', kinds: 1, countries: 2 });
  });

  it('exactly 3 hours between the visits is within, 3 h 01 min is not', () => {
    const second = (gap: number) => from(10 + gap, { deviceId: 'd2', place: BERLIN });
    expect(accessHint([from(0), second(3 * HOUR)])?.reason).toBe('sameTime');
    expect(accessHint([from(0), second(3 * HOUR + 1)])).toBeUndefined();
  });

  it('the order of the visits does not matter, and overlapping visits are no time apart', () => {
    const long = visit({ startedAt: at(0), lastAt: at(10 * HOUR) });
    const inside = from(5 * HOUR, { deviceId: 'd2', place: BERLIN });
    expect(accessHint([inside, long])?.reason).toBe('sameTime');
  });

  it('a long visit is compared with every later one that starts soon enough', () => {
    const long = visit({ startedAt: at(0), lastAt: at(10 * HOUR) });
    const near = from(HOUR, { deviceId: 'd2' });
    const far = from(12 * HOUR, { deviceId: 'd3', place: BERLIN });
    expect(accessHint([long, near, far])?.reason).toBe('sameTime');
  });

  it('the same device in Zürich and Berlin is a journey', () => {
    expect(accessHint([from(0), from(HOUR, { place: BERLIN })])).toBeUndefined();
  });

  it('two devices in Zürich and Bern at the same time are too near', () => {
    expect(accessHint([from(0), from(0, { deviceId: 'd2', place: BERN })])).toBeUndefined();
  });

  it('200 km is enough, 199 km is not', () => {
    // one degree of latitude is 111.195 km
    const north = (km: number): JournalVisitPlace => ({ ...ZURICH, latitude: ZURICH.latitude! + km / 111.19492664455873 });
    expect(accessHint([from(0), from(0, { deviceId: 'd2', place: north(200.000001) })])?.reason).toBe('sameTime');
    expect(accessHint([from(0), from(0, { deviceId: 'd2', place: north(199) })])).toBeUndefined();
  });

  it('three kinds of device in Zürich and Berlin, days apart', () => {
    expect(accessHint(threeKinds(BERLIN))).toEqual({ reason: 'spread', kinds: 3, countries: 2 });
  });

  it('three kinds of device in Zürich and Genf', () => {
    expect(accessHint(threeKinds(GENF))).toEqual({ reason: 'spread', kinds: 3, countries: 1 });
  });

  it('three kinds of device in one place', () => {
    expect(accessHint(threeKinds(ZURICH))).toBeUndefined();
  });

  it('two kinds of device far apart, days apart', () => {
    expect(accessHint(threeKinds(BERLIN).slice(1))).toBeUndefined();
  });

  it('sameTime wins over spread, with the kinds and countries filled', () => {
    const visits = [...threeKinds(BERLIN), from(0, { deviceId: 'd4', place: BERLIN })];
    expect(accessHint(visits)).toEqual({ reason: 'sameTime', kinds: 3, countries: 2 });
  });

  it('three IP addresses of one device', () => {
    expect(accessHint([from(0), from(HOUR, { ip: '203.0.113.6' }), from(2 * HOUR, { ip: '203.0.113.7' })])).toBeUndefined();
  });

  it('an unknown browser beside a known one on the same system is no further kind', () => {
    const visits = [
      from(0),
      from(2 * DAY, { browser: 'other' }), // the browser inside a mail app of the same phone
      from(4 * DAY, { deviceId: 'd3', os: 'Windows', browser: 'Edge', place: BERLIN }),
    ];
    expect(accessHint(visits)).toBeUndefined();
  });

  it('an unknown browser alone on its system is a kind', () => {
    const visits = [
      from(0),
      from(2 * DAY, { deviceId: 'd2', os: 'Android', browser: 'other' }),
      from(4 * DAY, { deviceId: 'd3', os: 'Windows', browser: 'Edge', place: BERLIN }),
    ];
    expect(accessHint(visits)).toEqual({ reason: 'spread', kinds: 3, countries: 2 });
  });

  it('ignores places that are missing, empty or without both coordinates', () => {
    for (const place of [undefined, { city: '', country: '' }, { city: 'Berlin', country: 'DE', latitude: 52.52 }]) {
      expect(accessHint([from(0), from(0, { deviceId: 'd2', place })])).toBeUndefined();
    }
  });

  it('ignores a place without a city, which is only the centre of a country', () => {
    expect(accessHint([from(0, { place: BERLIN }), from(0, { deviceId: 'd2', os: 'Android', place: GERMANY })])).toBeUndefined();
    const threeKindsAtHome = [
      from(0, { place: BERLIN }),
      from(2 * DAY, { deviceId: 'd2', os: 'Windows', browser: 'Edge', place: BERLIN }),
      from(4 * DAY, { deviceId: 'd3', os: 'Android', browser: 'Chrome', place: GERMANY }),
    ];
    expect(accessHint(threeKindsAtHome)).toBeUndefined();
  });

  it('does not count the country of a place without a city', () => {
    const austria = { city: '', country: 'AT', latitude: 47.33, longitude: 13.33 };
    expect(accessHint([...threeKinds(BERLIN), from(5 * DAY, { place: austria })])?.countries).toBe(2);
  });

  it('takes 0 / 0 as a place', () => {
    const nullIsland = { city: 'Null Island', country: '', latitude: 0, longitude: 0 };
    expect(accessHint([from(0), from(0, { deviceId: 'd2', place: nullIsland })])?.reason).toBe('sameTime');
  });

  it('stays quick with 5000 visits of one guest', () => {
    const places = [ZURICH, BERN, BERLIN];
    // Berlin only long after the others: no pair within 3 hours is far apart
    const visits = Array.from({ length: 5000 }, (_, i) => from(i < 4999 ? i : 30 * DAY, { deviceId: `d${i % 7}`, place: places[i < 4999 ? i % 2 : 2] }));
    const start = Date.now();
    expect(accessHint(visits)).toBeUndefined();
    expect(Date.now() - start).toBeLessThan(2000);
  });
});

const person = (key: string, name1 = key, name2 = ''): AvatarInfo => ({ key, name1, name2, modelType: 'person', type: '', subType: '', label: '' });
const stats = (personKey: string, extra: Partial<JournalGuestStats> = {}): JournalGuestStats =>
  ({ personKey, firstAt: at(0), lastAt: at(0), visits: 1, footprints: {}, ...extra });
/** A document that holds only what another feature writes. */
const seenOnly = (personKey: string): JournalGuestStats => ({ personKey, seen: {}, seenAt: at(0) }) as unknown as JournalGuestStats;
const link = (personKey: string, extra: { revokedAt?: string; expiresAt?: string } = {}) => ({ personKey, linkCode: `code-${personKey}`, ...extra });
const expiring = (minutes: number): JournalGuestVisit['expireAt'] => ({ toMillis: () => BASE + minutes * 60_000 }) as unknown as JournalGuestVisit['expireAt'];
const build = (extra: Partial<AccessInput> = {}) => buildGuestAccess({
  now: at(0), authorKeys: [], guests: [], links: [], unlisted: new Map(), visits: [], stats: [], comments: [], reactions: [], footprints: [], ...extra,
});

describe('buildGuestAccess', () => {
  it('is empty without any data', () => {
    expect(build()).toEqual({ rows: [], places: [], unknownPlaceVisits: 0, footprints: [] });
  });

  it('a guest who never opened the journal', () => {
    expect(build({ guests: [person('anna')], links: [link('anna')] }).rows).toEqual([
      { person: person('anna'), state: 'live', firstAt: '', lastAt: '', visits: 0, comments: 0, reactions: 0, ipCount: 0, addresses: [] },
    ]);
  });

  it('has one row for the guest list, live links and people with totals, without authors', () => {
    const view = build({
      authorKeys: ['aut'],
      guests: [person('anna'), person('aut')],
      links: [link('anna'), link('ben'), link('aut'), link('gone', { revokedAt: at(-10) })],
      stats: [stats('anna'), stats('cleo'), stats('aut')],
      unlisted: new Map([['ben', person('ben', 'Ben')]]),
    });
    expect(view.rows.map((r) => r.person.key).sort()).toEqual(['anna', 'ben', 'cleo']);
    expect(view.rows.find((r) => r.person.key === 'ben')?.person.name1).toBe('Ben');
  });

  it('gives a person who is not known any more a row without a name', () => {
    expect(build({ stats: [stats('x1')] }).rows[0].person).toEqual(person('x1', '', ''));
  });

  it('knows the state of the link', () => {
    const view = build({
      guests: ['live', 'future', 'past', 'blocked', 'renewed', 'none'].map((key) => person(key)),
      links: [
        link('live'),
        link('future', { expiresAt: at(1) }),
        link('past', { expiresAt: at(-1) }),
        link('blocked', { revokedAt: at(-5) }),
        link('renewed', { revokedAt: at(-5) }),
        link('renewed'),
      ],
    });
    expect(Object.fromEntries(view.rows.map((r) => [r.person.key, r.state]))).toEqual(
      { live: 'live', future: 'live', past: 'expired', blocked: 'blocked', renewed: 'live', none: 'none' },
    );
  });

  it('takes the best state of several links', () => {
    const past = { expiresAt: at(-1) };
    const revoked = { revokedAt: at(-5) };
    const view = build({
      guests: ['a', 'b', 'c'].map((key) => person(key)),
      links: [link('a', past), link('a'), link('b', revoked), link('b', past), link('c', revoked), link('c', past), link('c')],
    });
    expect(Object.fromEntries(view.rows.map((r) => [r.person.key, r.state]))).toEqual({ a: 'live', b: 'expired', c: 'live' });
  });

  it('gives a person off the guest list whose only link is expired a row', () => {
    const view = build({ links: [link('ben', { expiresAt: at(-1) })], unlisted: new Map([['ben', person('ben', 'Ben')]]) });
    expect(view.rows.map((r) => [r.person.name1, r.state])).toEqual([['Ben', 'expired']]);
  });

  it('sorts old documents without names or a title', () => {
    const bare = (key: string) => ({ key, modelType: 'person' }) as unknown as AvatarInfo;
    const view = build({
      guests: [person('anna'), bare('x'), bare('y')],
      stats: [stats('anna', { footprints: { a: 1, b: 1 } })],
      footprints: [{ key: 'a', title: 'A' }, { key: 'b' } as unknown as { key: string; title: string }],
    });
    expect(view.rows.map((r) => r.person.key)).toEqual(['anna', 'x', 'y']);
    expect(view.footprints.map((f) => [f.key, f.title])).toEqual([['b', ''], ['a', 'A']]);
  });

  it('takes first visit, last visit and number of visits from the totals', () => {
    const view = build({ guests: [person('anna')], stats: [stats('anna', { firstAt: at(-900), lastAt: at(-5), visits: 12 })] });
    expect(view.rows[0]).toMatchObject({ firstAt: at(-900), lastAt: at(-5), visits: 12 });
  });

  it('a document without totals counts as never opened', () => {
    const view = build({
      guests: [person('anna'), person('ben')],
      links: [link('old', { revokedAt: at(-5) })],
      stats: [seenOnly('anna'), stats('ben'), seenOnly('stray'), seenOnly('old')],
      unlisted: new Map([['old', person('old')]]),
    });
    // `old` keeps a row because a blocked link can be let in again
    expect(view.rows.map((r) => r.person.key)).toEqual(['ben', 'anna', 'old']);
    expect(view.rows[1]).toMatchObject({ firstAt: '', lastAt: '', visits: 0 });
    expect(view.footprints).toEqual([]);
  });

  it('orders hinted guests first, then the latest visit, never opened last', () => {
    const view = build({
      guests: [person('never'), person('old'), person('new'), person('hinted')],
      stats: [stats('old', { lastAt: at(-100) }), stats('new', { lastAt: at(-1) }), stats('hinted', { lastAt: at(-500) })],
      visits: [from(0, { personKey: 'hinted' }), from(0, { personKey: 'hinted', deviceId: 'd2', place: BERLIN })],
    });
    expect(view.rows.map((r) => r.person.key)).toEqual(['hinted', 'new', 'old', 'never']);
    expect(view.rows[0].hint?.reason).toBe('sameTime');
    expect(view.rows[1]).not.toHaveProperty('hint');
  });

  it('looks for a hint in the visits of one guest only', () => {
    const view = build({
      guests: [person('anna'), person('ben')],
      visits: [from(0), from(0, { personKey: 'ben', deviceId: 'd2', place: BERLIN })],
    });
    expect(view.rows.map((r) => r.hint)).toEqual([undefined, undefined]);
  });

  describe('the hint after a new link', () => {
    /** Zürich and Berlin at the same time, `minutes` after BASE. */
    const spreadAt = (minutes: number) => [from(minutes), from(minutes, { deviceId: 'd2', ip: '203.0.113.9', place: BERLIN })];
    const rowOf = (links: AccessInput['links'], visits: JournalGuestVisit[]) => build({ now: at(20 * DAY), guests: [person('anna')], links, visits }).rows[0];
    const ended = link('anna', { revokedAt: at(5 * DAY) });

    it('ignores visits from before, but still lists them', () => {
      const row = rowOf([ended, link('anna')], spreadAt(0));
      expect(row).not.toHaveProperty('hint');
      expect(row.ipCount).toBe(2);
      expect(row.addresses).toHaveLength(2);
    });

    it('does not mix visits of the old link with visits of the new one', () => {
      const [home, away] = spreadAt(5 * DAY + 5);
      expect(rowOf([ended, link('anna')], [{ ...home, startedAt: at(5 * DAY - 5) }, away])).not.toHaveProperty('hint');
    });

    it('comes back when the new link is spread too', () => {
      expect(rowOf([ended, link('anna')], [...spreadAt(0), ...spreadAt(6 * DAY)]).hint?.reason).toBe('sameTime');
    });

    it('stays when the new link is blocked, whatever the order of the links', () => {
      const blocked = link('anna', { revokedAt: at(8 * DAY) });
      expect(rowOf([ended, blocked], spreadAt(6 * DAY)).hint?.reason).toBe('sameTime');
      expect(rowOf([blocked, ended], spreadAt(6 * DAY)).hint?.reason).toBe('sameTime');
      expect(rowOf([ended, blocked], spreadAt(0))).not.toHaveProperty('hint');
    });

    it('stays when the guest is let in again', () => {
      expect(rowOf([link('anna')], spreadAt(6 * DAY)).hint?.reason).toBe('sameTime');
      expect(rowOf([ended, link('anna')], spreadAt(6 * DAY)).hint?.reason).toBe('sameTime');
    });

    it('starts anew after a link that ran out', () => {
      const ranOut = link('anna', { expiresAt: at(5 * DAY) });
      expect(rowOf([ranOut, link('anna')], spreadAt(0))).not.toHaveProperty('hint');
      expect(rowOf([ranOut, link('anna')], spreadAt(6 * DAY)).hint?.reason).toBe('sameTime');
    });

    it('stays when the new link has run out', () => {
      expect(rowOf([ended, link('anna', { expiresAt: at(9 * DAY) })], spreadAt(6 * DAY)).hint?.reason).toBe('sameTime');
    });

    it('counts all visits of a guest with one link, in any state', () => {
      for (const extra of [{}, { revokedAt: at(5 * DAY) }, { expiresAt: at(5 * DAY) }, { expiresAt: at(30 * DAY) }]) {
        expect(rowOf([link('anna', extra)], spreadAt(0)).hint?.reason).toBe('sameTime');
      }
    });

    it('takes no end from another link that still works, nor from another guest', () => {
      expect(rowOf([link('anna', { expiresAt: at(30 * DAY) }), link('anna')], spreadAt(0)).hint?.reason).toBe('sameTime');
      expect(rowOf([link('ben', { revokedAt: at(5 * DAY) }), link('anna')], spreadAt(0)).hint?.reason).toBe('sameTime');
    });
  });

  it('counts the live comments and reactions of each guest', () => {
    const view = build({
      guests: [person('anna')],
      comments: [{ authorKey: 'anna' }, { authorKey: 'anna', isArchived: false }, { authorKey: 'anna', isArchived: true }, { authorKey: 'ben' }, {}],
      reactions: [{ personKey: 'anna' }, { personKey: 'anna', isArchived: true }, {}],
    });
    expect(view.rows[0]).toMatchObject({ comments: 2, reactions: 1 });
  });

  it('groups the addresses by IP address and kind of device, newest first', () => {
    const view = build({
      guests: [person('anna')],
      visits: [
        from(0),
        from(300),
        from(100, { browser: 'other' }),
        from(200, { ip: '203.0.113.9', place: BERN }),
        from(50, { ip: '', place: undefined }),
      ],
    });
    const zurich = { city: 'Zürich', country: 'CH', os: 'iOS' };
    expect(view.rows[0].addresses).toEqual([
      { ...zurich, ip: '203.0.113.5', browser: 'Safari', visits: 2, lastAt: at(310) },
      { city: 'Bern', country: 'CH', os: 'iOS', ip: '203.0.113.9', browser: 'Safari', visits: 1, lastAt: at(210) },
      { ...zurich, ip: '203.0.113.5', browser: 'other', visits: 1, lastAt: at(110) },
      { city: '', country: '', os: 'iOS', ip: '', browser: 'Safari', visits: 1, lastAt: at(60) },
    ]);
    expect(view.rows[0].ipCount).toBe(2);
  });

  it('drops expired visits and keeps one without an end', () => {
    const view = build({
      guests: [person('anna')],
      visits: [
        from(0, { ip: '203.0.113.1', expireAt: expiring(1) }),
        from(0, { ip: '203.0.113.2', expireAt: expiring(0) }),
        from(0, { ip: '203.0.113.3', deviceId: 'd2', place: BERLIN, expireAt: expiring(-1) }),
        from(0, { ip: '203.0.113.4' }),
      ],
    });
    expect(view.rows[0].addresses.map((a) => a.ip).sort()).toEqual(['203.0.113.1', '203.0.113.4']);
    expect(view.rows[0]).not.toHaveProperty('hint');
    expect(view.places.map((p) => [p.city, p.visits])).toEqual([['Zürich', 2]]);
  });

  it('groups the places by coordinates and counts the visits without one', () => {
    const view = build({
      authorKeys: ['aut'],
      visits: [
        from(0),
        from(10),
        from(20, { personKey: 'ben' }),
        from(30, { place: BERLIN }),
        from(40, { place: { city: '', country: '', latitude: 0, longitude: 0 } }),
        from(50, { place: undefined }),
        from(60, { place: { city: '', country: '' } }),
        from(70, { place: { city: 'X', country: 'CH', longitude: 8 } }),
        from(80, { personKey: 'aut' }),
        from(90, { personKey: 'aut', place: undefined }),
      ],
    });
    expect(view.places).toEqual([
      { city: 'Zürich', country: 'CH', latitude: 47.3769, longitude: 8.5417, visits: 3, guests: 2 },
      { city: '', country: '', latitude: 0, longitude: 0, visits: 1, guests: 1 },
      { city: 'Berlin', country: 'DE', latitude: 52.52, longitude: 13.405, visits: 1, guests: 1 },
    ]);
    expect(view.unknownPlaceVisits).toBe(3);
  });

  it('names a place by its newest record that has a name', () => {
    const here = (city: string, country: string): JournalVisitPlace => ({ city, country, latitude: 47, longitude: 8 });
    const view = build({ visits: [from(0, { place: here('Alt', 'CH') }), from(200, { place: here('', '') }), from(100, { place: here('Neu', 'CH') })] });
    expect(view.places).toEqual([{ city: 'Neu', country: 'CH', latitude: 47, longitude: 8, visits: 3, guests: 1 }]);
  });

  it('keeps a place without a city on the map and in the address list', () => {
    const view = build({
      guests: [person('anna')],
      visits: [from(0, { place: BERLIN }), from(10, { deviceId: 'd2', ip: '203.0.113.9', place: GERMANY })],
    });
    expect(view.rows[0]).not.toHaveProperty('hint');
    expect(view.places.map((p) => [p.city, p.country])).toEqual([['', 'DE'], ['Berlin', 'DE']]);
    expect(view.rows[0].addresses.map((a) => [a.city, a.country])).toEqual([['', 'DE'], ['Berlin', 'DE']]);
  });

  it('ranks the footprints by the summed totals, without archived and missing ones and without authors', () => {
    const view = build({
      authorKeys: ['aut'],
      stats: [
        stats('anna', { footprints: { a: 2, b: 1, archived: 9, missing: 9 } }),
        stats('ben', { footprints: { b: 4 } }),
        stats('aut', { footprints: { a: 50 } }),
      ],
      footprints: [{ key: 'a', title: 'A' }, { key: 'b', title: 'B' }, { key: 'c', title: 'C' }, { key: 'archived', title: 'Z', isArchived: true }],
    });
    expect(view.footprints).toEqual([{ key: 'b', title: 'B', visits: 5, guests: 2 }, { key: 'a', title: 'A', visits: 2, guests: 1 }]);
  });

  it('stops the ranking at ten', () => {
    const keys = Array.from({ length: 12 }, (_, i) => `f${i}`);
    const view = build({
      stats: [stats('anna', { footprints: Object.fromEntries(keys.map((key, i) => [key, i + 1])) })],
      footprints: keys.map((key) => ({ key, title: key })),
    });
    expect(view.footprints.map((f) => f.key)).toEqual(keys.slice(2).reverse());
  });
});
