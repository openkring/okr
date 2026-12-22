import { describe, expect, it } from 'vitest';
import { DrawingVersionInfo, selectVersionsToKeep } from './drawing-versions';

const NOW = new Date('2026-12-22T10:00:00+01:00');

function v(key: string, createdAt: string, extra: Partial<DrawingVersionInfo> = {}): DrawingVersionInfo {
  return { key, createdAt, objectCount: 50, svgSize: 10000, restoredFrom: false, ...extra };
}

describe('selectVersionsToKeep', () => {
  it('returns an empty set for an empty list', () => {
    expect(selectVersionsToKeep([], NOW).size).toBe(0);
  });

  it('always keeps the current version', () => {
    expect([...selectVersionsToKeep([v('a', '2026-12-22T09:00:00+01:00')], NOW)]).toEqual(['a']);
  });

  it('keeps the last version of each day within 30 days', () => {
    const list = [
      v('c', '2026-12-20T18:00:00+01:00'),
      v('b', '2026-12-20T12:00:00+01:00'),
      v('a', '2026-12-20T09:00:00+01:00'),
    ];
    const keep = selectVersionsToKeep(list, NOW);
    expect(keep.has('c')).toBe(true);
    expect(keep.has('b')).toBe(false);
    expect(keep.has('a')).toBe(false);
  });

  it('keeps the last version of each ISO week older than 30 days', () => {
    // 2026-09-28 is Monday, 2026-10-02 Friday: ISO week 2026-W40
    const list = [
      v('cur', '2026-12-22T09:00:00+01:00'),
      v('fri', '2026-10-02T15:00:00+02:00'),
      v('mon', '2026-09-28T10:00:00+02:00'),
    ];
    const keep = selectVersionsToKeep(list, NOW);
    expect(keep.has('fri')).toBe(true);
    expect(keep.has('mon')).toBe(false);
  });

  it('still thins weekly (not coarser) for versions older than a year', () => {
    const list = [
      v('cur', '2026-12-22T09:00:00+01:00'),
      v('fri', '2025-06-06T15:00:00+02:00'),
      v('mon', '2025-06-02T10:00:00+02:00'),
    ];
    const keep = selectVersionsToKeep(list, NOW);
    expect(keep.has('fri')).toBe(true);
    expect(keep.has('mon')).toBe(false);
  });

  it('keeps a version whose object count changed by >= 20 % vs the previous kept one', () => {
    const list = [
      v('cur', '2026-12-22T09:00:00+01:00', { objectCount: 20 }),
      v('big', '2026-12-20T10:00:00+01:00', { objectCount: 20 }),
      v('small', '2026-10-01T10:00:00+02:00', { objectCount: 20 }),
      v('base', '2026-10-01T09:00:00+02:00', { objectCount: 16 }), // 16 -> 20 = +25 %
    ];
    // 'base' is oldest, kept only by bucket rules: it is not the week winner (small is) -> dropped;
    // 'small' is the week winner and kept.
    const keep = selectVersionsToKeep(list, NOW);
    expect(keep.has('small')).toBe(true);
    expect(keep.has('base')).toBe(false);

    const list2 = [
      v('cur', '2026-12-22T09:00:00+01:00', { objectCount: 100 }),
      v('mid', '2026-10-01T10:00:00+02:00', { objectCount: 100 }),
      v('x', '2026-10-01T09:00:00+02:00', { objectCount: 125 }), // vs oldest: +25 %
      v('old', '2026-09-01T09:00:00+02:00', { objectCount: 100 }),
    ];
    const keep2 = selectVersionsToKeep(list2, NOW);
    expect(keep2.has('x')).toBe(true);
  });

  it('keeps a version whose object count changed by >= 10 objects vs the previous kept one', () => {
    const list = [
      v('cur', '2026-12-22T09:00:00+01:00', { objectCount: 1000 }),
      v('mid', '2026-10-01T10:00:00+02:00', { objectCount: 1000 }),
      v('x', '2026-10-01T09:00:00+02:00', { objectCount: 1010 }), // +1 % but +10 objects
      v('old', '2026-09-01T09:00:00+02:00', { objectCount: 1000 }),
    ];
    expect(selectVersionsToKeep(list, NOW).has('x')).toBe(true);
    const small = list.map((e) => (e.key === 'x' ? { ...e, objectCount: 1009 } : e));
    expect(selectVersionsToKeep(small, NOW).has('x')).toBe(false);
  });

  it('keeps a version whose SVG size changed by >= 25 %', () => {
    const list = [
      v('cur', '2026-12-22T09:00:00+01:00'),
      v('mid', '2026-10-01T10:00:00+02:00'),
      v('x', '2026-10-01T09:00:00+02:00', { svgSize: 12500 }),
      v('old', '2026-09-01T09:00:00+02:00'),
    ];
    expect(selectVersionsToKeep(list, NOW).has('x')).toBe(true);
    const small = list.map((e) => (e.key === 'x' ? { ...e, svgSize: 12400 } : e));
    expect(selectVersionsToKeep(small, NOW).has('x')).toBe(false);
  });

  it('compares against the last kept version, not the immediate predecessor', () => {
    const list = [
      v('cur', '2026-12-22T09:00:00+01:00', { objectCount: 40 }),
      v('w', '2026-10-01T11:00:00+02:00', { objectCount: 40 }),
      v('x2', '2026-10-01T10:00:00+02:00', { objectCount: 49 }), // +22.5 % vs kept K, only +6.5 % vs x1
      v('x1', '2026-10-01T09:00:00+02:00', { objectCount: 46 }), // +15 % / 6 objects vs kept K
      v('k', '2026-09-01T09:00:00+02:00', { objectCount: 40 }),
    ];
    const keep = selectVersionsToKeep(list, NOW);
    expect(keep.has('x1')).toBe(false);
    expect(keep.has('x2')).toBe(true);
  });

  it('does not divide by zero when the base has no objects', () => {
    const list = [
      v('cur', '2026-12-22T09:00:00+01:00', { objectCount: 5, svgSize: 100 }),
      v('mid', '2026-10-01T10:00:00+02:00', { objectCount: 5, svgSize: 100 }),
      v('x', '2026-10-01T09:00:00+02:00', { objectCount: 0, svgSize: 0 }),
      v('old', '2026-09-01T09:00:00+02:00', { objectCount: 0, svgSize: 0 }),
    ];
    expect(() => selectVersionsToKeep(list, NOW)).not.toThrow();
    const grow = [
      v('cur', '2026-12-22T09:00:00+01:00', { objectCount: 12 }),
      v('mid', '2026-10-01T10:00:00+02:00', { objectCount: 12 }),
      v('old', '2026-09-01T09:00:00+02:00', { objectCount: 0 }),
    ];
    expect(selectVersionsToKeep(grow, NOW).has('mid')).toBe(true);
  });

  it('keeps a version that was restored from', () => {
    const list = [
      v('cur', '2026-12-22T09:00:00+01:00'),
      v('late', '2026-12-20T18:00:00+01:00'),
      v('r', '2026-12-20T09:00:00+01:00', { restoredFrom: true }),
    ];
    expect(selectVersionsToKeep(list, NOW).has('r')).toBe(true);
  });

  it('buckets days by Zurich local date across the DST change (2026-10-25)', () => {
    // 2026-10-24T22:30Z = 2026-10-25 00:30 Zurich (CEST); 2026-10-25T22:30Z = 2026-10-25 23:30 Zurich (CET)
    const now = new Date('2026-10-27T10:00:00Z');
    const list = [
      v('cur', '2026-10-27T09:00:00Z'),
      v('late', '2026-10-25T22:30:00Z'),
      v('early', '2026-10-24T22:30:00Z'),
    ];
    const keep = selectVersionsToKeep(list, now);
    expect(keep.has('late')).toBe(true);
    expect(keep.has('early')).toBe(false); // same Zurich day as 'late', but 24 h apart in UTC days
    // 22:30Z on the 24th is the 25th in Zurich: in UTC buckets they would be two separate days
  });

  it('works on unsorted input and tolerates duplicate keys', () => {
    const list = [
      v('a', '2026-12-20T09:00:00+01:00'),
      v('cur', '2026-12-22T09:00:00+01:00'),
      v('a', '2026-12-20T09:00:00+01:00'),
    ];
    const keep = selectVersionsToKeep(list, NOW);
    expect(keep.has('cur')).toBe(true);
    expect(keep.has('a')).toBe(true);
  });

  it('is idempotent: running on its own output keeps everything', () => {
    const list: DrawingVersionInfo[] = [];
    for (let i = 0; i < 90; i++) {
      const d = new Date(NOW.getTime() - i * 9 * 3600 * 1000);
      list.push(v(`k${i}`, d.toISOString(), { objectCount: 40 + (i % 7) * 3, svgSize: 10000 + (i % 5) * 900, restoredFrom: i === 33 }));
    }
    const first = selectVersionsToKeep(list, NOW);
    expect(first.size).toBeLessThan(list.length);
    const second = selectVersionsToKeep(
      list.filter((e) => first.has(e.key)),
      NOW,
    );
    expect([...second].sort()).toEqual([...first].sort());
  });
});
