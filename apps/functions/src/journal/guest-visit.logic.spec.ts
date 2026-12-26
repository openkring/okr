import { describe, expect, it } from 'vitest';
import { JournalGuestStats, JournalGuestVisit } from '@okr/shared-models';

import { MAX_NEW_VISITS_PER_HOUR, planVisit, StoredVisit, VisitInput, VisitWrite } from './guest-visit.logic';

const BASE = Date.parse('2027-01-10T10:00:00.000Z');
const at = (minutes: number): string => new Date(BASE + minutes * 60_000).toISOString();
const input = (minutes: number, extra: Partial<VisitInput> = {}): VisitInput =>
  ({ now: at(minutes), personKey: 'anna', ip: '203.0.113.5', deviceId: 'd1', os: 'iOS', browser: 'Safari', ...extra });
const stored = (key: string, extra: Partial<JournalGuestVisit> = {}): StoredVisit => ({
  key,
  visit: { personKey: 'anna', startedAt: at(0), lastAt: at(0), ip: '203.0.113.5', deviceId: 'd1', os: 'iOS', browser: 'Safari', footprintKeys: [], ...extra },
});

/** Applies the calls one after the other, as the transaction does. */
function run(...calls: VisitInput[]): { visits: StoredVisit[]; stats: JournalGuestStats | undefined; last: VisitWrite | undefined } {
  const visits = new Map<string, JournalGuestVisit>();
  let stats: JournalGuestStats | undefined;
  let last: VisitWrite | undefined;
  for (const call of calls) {
    last = planVisit(call, [...visits].map(([key, visit]) => ({ key, visit })), stats);
    if (!last) continue;
    visits.set(last.key ?? `v${visits.size + 1}`, last.visit);
    stats = last.stats;
  }
  return { visits: [...visits].map(([key, visit]) => ({ key, visit })), stats, last };
}

describe('planVisit', () => {
  it('the first visit makes a record and the totals', () => {
    expect(planVisit(input(0), [], undefined)).toEqual({
      visit: { personKey: 'anna', startedAt: at(0), lastAt: at(0), ip: '203.0.113.5', deviceId: 'd1', os: 'iOS', browser: 'Safari', footprintKeys: [] },
      stats: { personKey: 'anna', firstAt: at(0), lastAt: at(0), visits: 1, footprints: {} },
    });
  });

  it('a call after 10 minutes continues the visit', () => {
    const { last, visits } = run(input(0), input(10));
    expect(last).toMatchObject({ key: 'v1', visit: { startedAt: at(0), lastAt: at(10) }, stats: { firstAt: at(0), lastAt: at(10), visits: 1 } });
    expect(visits).toHaveLength(1);
  });

  it('the gap counts from the last activity, not from the start', () => {
    const { stats, visits } = run(input(0), input(25), input(50));
    expect(stats?.visits).toBe(1);
    expect(visits).toHaveLength(1);
  });

  it('a call after 31 minutes is a new visit', () => {
    const { last, visits } = run(input(0), input(31));
    expect(last?.key).toBeUndefined();
    expect(last?.visit).toMatchObject({ startedAt: at(31), lastAt: at(31) });
    expect(last?.stats).toMatchObject({ firstAt: at(0), lastAt: at(31), visits: 2 });
    expect(visits).toHaveLength(2);
  });

  it('another IP address within the visit makes a record that carries the footprints over', () => {
    const { last } = run(input(0, { footprintKey: 'f1' }), input(5, { ip: '198.51.100.7' }));
    expect(last?.key).toBeUndefined();
    expect(last?.visit).toMatchObject({ ip: '198.51.100.7', startedAt: at(5), lastAt: at(5), footprintKeys: ['f1'] });
    expect(last?.stats).toMatchObject({ visits: 1, footprints: { f1: 1 } });
  });

  it('a footprint counts once per visit, also after a change of IP address', () => {
    const { stats, visits } = run(
      input(0), input(1, { footprintKey: 'f1' }), input(2, { footprintKey: 'f1' }), input(3, { footprintKey: 'f1', ip: '198.51.100.7' }), input(4, { footprintKey: 'f1' }),
    );
    expect(stats).toMatchObject({ visits: 1, footprints: { f1: 1 } });
    expect(visits.map((v) => v.visit.footprintKeys)).toEqual([['f1'], ['f1'], ['f1']]);
  });

  it('a footprint opened in a second visit counts again', () => {
    const { stats } = run(input(0, { footprintKey: 'f1' }), input(40, { footprintKey: 'f1' }), input(41, { footprintKey: 'f2' }));
    expect(stats).toMatchObject({ visits: 2, footprints: { f1: 2, f2: 1 } });
  });

  it('open without an earlier visit starts one', () => {
    const { last } = run(input(0, { footprintKey: 'f1' }));
    expect(last?.key).toBeUndefined();
    expect(last?.visit.footprintKeys).toEqual(['f1']);
    expect(last?.stats).toMatchObject({ visits: 1, footprints: { f1: 1 } });
  });

  it('ignores the record of another guest on the same device, and another device of this guest', () => {
    const recent = [stored('v1', { personKey: 'ben', footprintKeys: ['f9'] }), stored('v2', { deviceId: 'd2', footprintKeys: ['f8'] })];
    const write = planVisit(input(5), recent, undefined);
    expect(write?.key).toBeUndefined();
    expect(write?.visit).toMatchObject({ personKey: 'anna', deviceId: 'd1', footprintKeys: [] });
    expect(write?.stats.visits).toBe(1);
  });

  describe('hourly limit', () => {
    const full = Array.from({ length: MAX_NEW_VISITS_PER_HOUR }, (_, i) => stored(`v${i}`, { deviceId: `x${i}`, startedAt: at(1), lastAt: at(1) }));
    const stats: JournalGuestStats = { personKey: 'anna', firstAt: at(0), lastAt: at(1), visits: 30, footprints: {} };

    it('refuses a new record', () => {
      expect(planVisit(input(5), full, stats)).toBeUndefined();
      expect(planVisit(input(5, { deviceId: 'x3', ip: '198.51.100.7' }), full, stats)).toBeUndefined();
    });

    it('still continues the current visit', () => {
      expect(planVisit(input(5, { deviceId: 'x3', footprintKey: 'f1' }), full, stats)).toMatchObject({ key: 'v3', visit: { lastAt: at(5), footprintKeys: ['f1'] } });
    });

    it('counts neither other guests nor records started more than an hour ago', () => {
      const others = full.map((s, i) => (i === 0 ? stored('v0', { personKey: 'ben', startedAt: at(1), lastAt: at(1) }) : s));
      expect(planVisit(input(5), others, stats)).toBeDefined();
      const older = full.map((s, i) => (i === 0 ? stored('v0', { deviceId: 'x0', startedAt: at(-60), lastAt: at(1) }) : s));
      expect(planVisit(input(5), older, stats)).toBeDefined();
    });
  });

  it('keeps the place of the current record, but does not carry it to another IP address', () => {
    const place = { city: 'Zürich', country: 'CH', latitude: 47.4, longitude: 8.5 };
    expect(planVisit(input(5), [stored('v1', { place })], undefined)?.visit.place).toEqual(place);
    expect(planVisit(input(5, { ip: '198.51.100.7' }), [stored('v1', { place })], undefined)?.visit).not.toHaveProperty('place');
  });

  it('continues the newest record, whatever the order', () => {
    const recent = [stored('v2', { lastAt: at(9), startedAt: at(5) }), stored('v1', { lastAt: at(4), ip: '198.51.100.7' })];
    expect(planVisit(input(10), recent, undefined)?.key).toBe('v2');
    expect(planVisit(input(10), [...recent].reverse(), undefined)?.key).toBe('v2');
  });

  describe('requests out of order', () => {
    it('never move lastAt backwards', () => {
      const { last } = run(input(10), input(9));
      expect(last).toMatchObject({ key: 'v1', visit: { lastAt: at(10) }, stats: { lastAt: at(10), visits: 1 } });
    });

    it('count a footprint once when they come from two IP addresses', () => {
      const { stats } = run(input(10), input(9, { ip: '198.51.100.7', footprintKey: 'f1' }), input(9.5, { footprintKey: 'f1' }), input(11, { footprintKey: 'f1' }));
      expect(stats).toEqual({ personKey: 'anna', firstAt: at(9), lastAt: at(11), visits: 1, footprints: { f1: 1 } });
    });

    it('a second device seen slightly earlier keeps the totals in order', () => {
      const { stats } = run(input(10), input(9, { deviceId: 'd2' }));
      expect(stats).toMatchObject({ firstAt: at(9), lastAt: at(10), visits: 2 });
    });
  });

  it('counts footprints whose key is a property name of every object', () => {
    const { stats } = run(input(0, { footprintKey: '__proto__' }), input(1, { footprintKey: 'constructor' }), input(40, { footprintKey: '__proto__' }));
    expect(Object.entries(stats?.footprints ?? {})).toEqual([['__proto__', 2], ['constructor', 1]]);
  });
});
