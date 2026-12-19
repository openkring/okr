import { describe, expect, it, vi } from 'vitest';

import type { FlyStop } from './journal-flyover.util';
import { bearingOf, groundHeights, map3dCameras, map3dPath, map3dTour, wrapLng } from './journal-map3d.util';

const ZERMATT = { lat: 46.0207, lng: 7.7491 };
const SCHWARZSEE = { lat: 45.9914, lng: 7.7098 };
const stop = (key: string, lat: number, lng: number, transport?: FlyStop['transport']): FlyStop => ({ key, lat, lng, at: '', title: key, transport });

describe('journal 3D view', () => {
  it('bearing: the four directions', () => {
    expect(bearingOf({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(0);
    expect(bearingOf({ lat: 0, lng: 0 }, { lat: 0, lng: 1 })).toBeCloseTo(90);
    expect(bearingOf({ lat: 0, lng: 0 }, { lat: -1, lng: 0 })).toBeCloseTo(180);
    expect(bearingOf({ lat: 0, lng: 0 }, { lat: 0, lng: -1 })).toBeCloseTo(270);
  });

  it('wraps longitudes beyond the date line and leaves the others', () => {
    expect(wrapLng(190)).toBe(-170);
    expect(wrapLng(-190)).toBe(170);
    expect(wrapLng(180)).toBe(180);
    expect(wrapLng(7.5)).toBe(7.5);
  });

  it('a camera looks at the ground height, in the direction of travel', () => {
    const [first, second] = map3dCameras([ZERMATT, SCHWARZSEE], [1600, 2550]);
    expect(first.center).toEqual({ ...ZERMATT, altitude: 1600 });
    expect(second.center.altitude).toBe(2550);
    expect(first.heading).toBeCloseTo(bearingOf(ZERMATT, SCHWARZSEE));
    expect(second.heading).toBeCloseTo(first.heading);
  });

  it('without a ground height the camera stays above the highest mountain', () => {
    for (const height of [null, undefined, NaN]) {
      const [camera] = map3dCameras([ZERMATT], [height]);
      expect(camera.center.altitude + camera.range * Math.cos((camera.tilt * Math.PI) / 180)).toBeGreaterThan(8849);
    }
  });

  it('a second footprint at the same place keeps the direction; a single one looks north', () => {
    const cameras = map3dCameras([ZERMATT, SCHWARZSEE, SCHWARZSEE], [0, 0, 0]);
    expect(cameras[2].heading).toBe(cameras[1].heading);
    expect(map3dCameras([ZERMATT], [0])[0].heading).toBe(0);
  });

  it('the journey skips footprints at the place just visited, not a return', () => {
    expect(map3dTour([ZERMATT, ZERMATT, SCHWARZSEE, ZERMATT])).toEqual([0, 2, 3]);
    expect(map3dTour([])).toEqual([]);
  });

  it('the path joins the legs without doubling the stops, longitudes inside ±180°', () => {
    expect(map3dPath([stop('a', 1, 2), stop('b', 3, 4), stop('c', 5, 6)], [])).toEqual([{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }, { lat: 5, lng: 6 }]);
    expect(map3dPath([stop('a', 1, 2)], [])).toEqual([]);
    const overDateLine = map3dPath([stop('a', 10, 170), stop('b', 10, -170, 'plane')], []);
    expect(overDateLine.every((p) => p.lng >= -180 && p.lng <= 180)).toBe(true);
  });
});

const stops = (n: number) => Array.from({ length: n }, (_, i) => ({ lat: i / 10, lng: 7, key: `${i}`, title: 'x' }));

describe('groundHeights', () => {
  it('asks in calls of at most 100 points and sends positions only', async () => {
    const heights = vi.fn(async (points: { lat: number; lng: number }[]) => ({ alts: points.map((p) => p.lat) }));
    const result = await groundHeights(heights, stops(101));
    expect(heights.mock.calls.map(([points]) => points.length)).toEqual([100, 2]); // a single point goes twice, the minimum is 2
    expect(heights.mock.calls[0][0][0]).toEqual({ lat: 0, lng: 7 });
    expect(result).toHaveLength(101);
    expect(result[100]).toBe(10);
  });

  it('gives null on an error and when the answer is late', async () => {
    expect(await groundHeights(() => Promise.reject(new Error('x')), stops(2))).toEqual([null, null]);
    vi.useFakeTimers();
    const late = groundHeights(() => new Promise(() => undefined), stops(1));
    await vi.advanceTimersByTimeAsync(6000);
    expect(await late).toEqual([null]);
    vi.useRealTimers();
  });
});
