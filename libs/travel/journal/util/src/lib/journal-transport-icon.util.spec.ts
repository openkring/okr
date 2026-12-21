import { describe, expect, it } from 'vitest';
import type { FlyStop, FlyTimeline } from './journal-flyover.util';
import { iconImageSrc, legIconsOf, pathMidpoint, transportIconOf } from './journal-transport-icon.util';

const stop = (key: string, lng: number, lat: number, transport?: FlyStop['transport']): FlyStop =>
  ({ key, lng, lat, at: '', title: key, ...(transport ? { transport } : {}) });

describe('transportIconOf', () => {
  it('names the icon of plane, ship, bus and train', () => {
    expect(['plane', 'ship', 'bus', 'train'].map((m) => transportIconOf(m as FlyStop['transport']))).toEqual(['airplane', 'boat', 'bus', 'train']);
  });

  it('has none for no transport or a mode without an icon', () => {
    expect(transportIconOf(undefined)).toBe('');
    expect(transportIconOf('')).toBe('');
    expect(transportIconOf('motorbike')).toBe('');
  });

  it('draws on foot as hiking and ski with the ski icon', () => {
    expect(transportIconOf('foot')).toBe('hiking');
    expect(transportIconOf('ski')).toBe('ski');
  });
});

describe('pathMidpoint', () => {
  it('is halfway along the path, not between its ends', () => {
    const [lng, lat] = pathMidpoint([[0, 0], [10, 0], [20, 0]]) ?? [];
    expect(lng).toBeCloseTo(10);
    expect(lat).toBeCloseTo(0);
    expect(pathMidpoint([[0, 0], [4, 0]])?.[0]).toBeCloseTo(2);
  });

  it('measures as the map draws: halfway up a north-south line lies north of the mean latitude', () => {
    const [, lat] = pathMidpoint([[0, 0], [0, 60]]) ?? [];
    expect(lat).toBeGreaterThan(30);
    expect(lat).toBeLessThan(60);
  });

  it('is the point itself for a path of one point or of repeated points, undefined for none', () => {
    expect(pathMidpoint([[3, 4]])).toEqual([3, 4]);
    expect(pathMidpoint([[3, 4], [3, 4]])).toEqual([3, 4]);
    expect(pathMidpoint([])).toBeUndefined();
  });
});

describe('legIconsOf', () => {
  it('puts one icon on each leg with a transport that has an icon, planned legs marked', () => {
    const b = stop('b', 10, 0, 'ship');
    const c = stop('c', 20, 0, 'motorbike');
    const d = stop('d', 30, 0, 'plane');
    const timeline: FlyTimeline = {
      start: stop('a', 0, 0), totalMs: 0,
      legs: [
        { to: b, transport: 'ship', path: [[0, 0], [10, 0]], durationMs: 1 },
        { to: c, transport: 'motorbike', path: [[10, 0], [20, 0]], durationMs: 1 },
        { to: d, transport: 'plane', path: [[20, 0], [30, 0]], durationMs: 1, planned: true },
        { to: stop('e', 40, 0), path: [[30, 0], [40, 0]], durationMs: 1 },
      ],
    };
    const icons = legIconsOf(timeline);
    expect(icons.map((i) => [i.transport, i.icon, i.planned, Math.round(i.lng)])).toEqual([['ship', 'boat', false, 5], ['plane', 'airplane', true, 25]]);
    expect(legIconsOf(undefined)).toEqual([]);
  });

  it('puts a flight\'s icon between its ends when the map draws flights straight', () => {
    const arc: [number, number][] = [[0, 0], [5, 20], [10, 0]];
    const timeline: FlyTimeline = { start: stop('a', 0, 0), totalMs: 0, legs: [{ to: stop('b', 10, 0, 'plane'), transport: 'plane', path: arc, durationMs: 1 }] };
    expect(legIconsOf(timeline)[0].lat).toBeGreaterThan(10);
    expect(legIconsOf(timeline, 'straight-flights')[0].lat).toBeCloseTo(0);
    expect(legIconsOf(timeline, 'straight')[0].lat).toBeCloseTo(0);
  });
});

describe('iconImageSrc', () => {
  it('percent-encodes a raw SVG data URL, so a colour does not end it', () => {
    const src = iconImageSrc('data:image/svg+xml;utf8,<svg fill="#fff"/>');
    expect(src.startsWith('data:image/svg+xml;utf8,')).toBe(true);
    expect(src).not.toContain('#');
    expect(decodeURIComponent(src.slice(24))).toBe('<svg fill="#fff"/>');
  });

  it('leaves any other URL alone', () => {
    expect(iconImageSrc('https://x.test/logo/icons/bus.svg')).toBe('https://x.test/logo/icons/bus.svg');
  });
});
