import { describe, expect, it } from 'vitest';

import { PresentationItem } from '@okr/shared-models';

import {
  Camera,
  cameraForRect,
  cameraTransform,
  interpolateCamera,
  itemsBounds,
  legCameraAt,
  MAX_ZOOM,
  MIN_ZOOM,
  stopRect,
} from './presentation-camera.util';
import { createItem, createPresentation, createStop } from './presentation.util';

function item(key: string, x: number, y: number, w: number, h: number, rotation = 0): PresentationItem {
  return { ...createItem('text', x, y, 0), key, w, h, rotation };
}

const ORIGIN: Camera = { x: 0, y: 0, zoom: 1, rotation: 0 };

describe('cameraForRect', () => {
  it('cameraForRect centres the rect and fits the tighter axis with padding', () => {
    const c = cameraForRect({ x: 0, y: 0, w: 1000, h: 500, rotation: 0 }, 1000, 1000, 0);
    expect(c).toEqual({ x: 500, y: 250, zoom: 1, rotation: 0 });
  });

  it('applies the padding on each side', () => {
    const c = cameraForRect({ x: 0, y: 0, w: 1000, h: 1000, rotation: 0 }, 1000, 1000, 0.05);
    expect(c.zoom).toBeCloseTo(0.9);
  });

  it('defaults the padding to 5 %', () => {
    expect(cameraForRect({ x: 0, y: 0, w: 1000, h: 1000, rotation: 0 }, 1000, 1000).zoom).toBeCloseTo(0.9);
  });

  it('cameraForRect clamps zoom to MIN_ZOOM…MAX_ZOOM', () => {
    expect(cameraForRect({ x: 0, y: 0, w: 1, h: 1, rotation: 0 }, 1000, 1000, 0).zoom).toBe(MAX_ZOOM);
    expect(cameraForRect({ x: 0, y: 0, w: 1e7, h: 1e7, rotation: 0 }, 1000, 1000, 0).zoom).toBe(MIN_ZOOM);
  });

  it('falls back to zoom 1 for a zero-size rect', () => {
    expect(cameraForRect({ x: 10, y: 20, w: 0, h: 0, rotation: 0 }, 1000, 1000, 0)).toEqual({ x: 10, y: 20, zoom: 1, rotation: 0 });
  });

  it('cameraForRect counter-rotates for a rotated rect', () => {
    const c = cameraForRect({ x: 0, y: 0, w: 1000, h: 500, rotation: 30 }, 1000, 1000, 0);
    expect(c.rotation).toBe(30);
    expect(c.zoom).toBe(1); // fits the rect's own w/h, not its rotated bounding box
  });
});

describe('interpolateCamera', () => {
  it('returns the ends at t = 0 and t = 1', () => {
    const b: Camera = { x: 100, y: 50, zoom: 2, rotation: 90 };
    expect(interpolateCamera(ORIGIN, b, 0, 'linear')).toEqual(ORIGIN);
    const end = interpolateCamera(ORIGIN, b, 1, 'linear');
    expect(end.x).toBeCloseTo(100);
    expect(end.zoom).toBeCloseTo(2);
    expect(end.rotation).toBeCloseTo(90);
  });

  it('interpolateCamera interpolates zoom on a log scale', () => {
    const m = interpolateCamera({ x: 0, y: 0, zoom: 1, rotation: 0 }, { x: 0, y: 0, zoom: 4, rotation: 0 }, 0.5, 'linear');
    expect(m.zoom).toBeCloseTo(2);
  });

  it('interpolates x and y linearly', () => {
    const m = interpolateCamera(ORIGIN, { x: 100, y: -40, zoom: 1, rotation: 0 }, 0.25, 'linear');
    expect(m.x).toBeCloseTo(25);
    expect(m.y).toBeCloseTo(-10);
  });

  it.each([
    ['zoom-in', { x: 0, y: 0, zoom: 0.2, rotation: 0 }, { x: 4000, y: 1000, zoom: 4, rotation: 0 }],
    ['zoom-out', { x: 0, y: 0, zoom: 4, rotation: 0 }, { x: 4000, y: 1000, zoom: 0.2, rotation: 0 }],
  ] as [string, Camera, Camera][])('the target screen offset never increases on a %s leg', (_name, a, b) => {
    for (const easing of ['linear', 'ease-in-out'] as const) {
      let prevX = Infinity;
      let prevY = Infinity;
      for (let i = 0; i <= 100; i++) {
        const c = interpolateCamera(a, b, i / 100, easing);
        const offX = Math.abs((b.x - c.x) * c.zoom);
        const offY = Math.abs((b.y - c.y) * c.zoom);
        expect(offX).toBeLessThanOrEqual(prevX + 1e-9);
        expect(offY).toBeLessThanOrEqual(prevY + 1e-9);
        prevX = offX;
        prevY = offY;
      }
      const end = interpolateCamera(a, b, 1, easing);
      expect(end.x).toBeCloseTo(b.x);
      expect(end.y).toBeCloseTo(b.y);
      expect(interpolateCamera(a, b, 0, easing)).toEqual(a);
    }
  });

  it('interpolateCamera takes the shorter arc for rotation', () => {
    const m = interpolateCamera({ ...ORIGIN, rotation: 350 }, { ...ORIGIN, rotation: 10 }, 0.5, 'linear');
    expect(((m.rotation % 360) + 360) % 360).toBeCloseTo(0);
    const q = interpolateCamera({ ...ORIGIN, rotation: 350 }, { ...ORIGIN, rotation: 10 }, 0.25, 'linear');
    expect(((q.rotation % 360) + 360) % 360).toBeCloseTo(355);
  });

  it('ease-in-out is symmetric and slower at the ends', () => {
    const b: Camera = { x: 100, y: 0, zoom: 1, rotation: 0 };
    expect(interpolateCamera(ORIGIN, b, 0.5, 'ease-in-out').x).toBeCloseTo(50);
    expect(interpolateCamera(ORIGIN, b, 0.1, 'ease-in-out').x).toBeLessThan(10);
  });

  it('clamps t to 0…1', () => {
    const b: Camera = { x: 100, y: 0, zoom: 1, rotation: 0 };
    expect(interpolateCamera(ORIGIN, b, 2, 'linear').x).toBeCloseTo(100);
    expect(interpolateCamera(ORIGIN, b, -1, 'linear').x).toBeCloseTo(0);
  });
});

describe('legCameraAt', () => {
  const a: Camera = { x: 0, y: 0, zoom: 4, rotation: 0 };
  const b: Camera = { x: 1000, y: 0, zoom: 4, rotation: 0 };
  const overview: Camera = { x: 500, y: 300, zoom: 0.2, rotation: 0 };

  it('legCameraAt passes through the overview at t = 0.5', () => {
    const m = legCameraAt(a, b, overview, 0.5, 'ease-in-out');
    expect(m.x).toBeCloseTo(overview.x);
    expect(m.y).toBeCloseTo(overview.y);
    expect(m.zoom).toBeCloseTo(overview.zoom);
  });

  it('starts at a and ends at b via the overview', () => {
    expect(legCameraAt(a, b, overview, 0, 'linear').x).toBeCloseTo(0);
    expect(legCameraAt(a, b, overview, 1, 'linear').x).toBeCloseTo(1000);
    expect(legCameraAt(a, b, overview, 0.25, 'linear')).toEqual(interpolateCamera(a, overview, 0.5, 'linear'));
    expect(legCameraAt(a, b, overview, 0.75, 'linear')).toEqual(interpolateCamera(overview, b, 0.5, 'linear'));
  });

  it('without an overview it is a plain interpolation', () => {
    expect(legCameraAt(a, b, undefined, 0.5, 'linear')).toEqual(interpolateCamera(a, b, 0.5, 'linear'));
  });
});

describe('bounds and stop rects', () => {
  it('itemsBounds of no items is a zero rect', () => {
    expect(itemsBounds([])).toEqual({ x: 0, y: 0, w: 0, h: 0, rotation: 0 });
  });

  it('itemsBounds spans all items', () => {
    expect(itemsBounds([item('a', 0, 0, 100, 100), item('b', 200, 50, 100, 200)])).toEqual({ x: 0, y: 0, w: 300, h: 250, rotation: 0 });
  });

  it('itemsBounds includes the corners of rotated items', () => {
    const r = itemsBounds([item('a', 0, 0, 100, 100, 45)]);
    const half = 50 * Math.SQRT2;
    expect(r.x).toBeCloseTo(50 - half);
    expect(r.w).toBeCloseTo(2 * half);
  });

  it('stopRect frames the item, the viewport or the whole canvas', () => {
    const p = createPresentation('t');
    p.items = [item('a', 10, 20, 300, 200, 15), item('b', 1000, 1000, 100, 100)];
    expect(stopRect(createStop('item', 'a'), p)).toEqual({ x: 10, y: 20, w: 300, h: 200, rotation: 15 });
    const vp = { ...createStop('viewport'), x: 5, y: 6, w: 70, h: 80, rotation: 10 };
    expect(stopRect(vp, p)).toEqual({ x: 5, y: 6, w: 70, h: 80, rotation: 10 });
    p.items[0].rotation = 0; // axis-aligned so the overview bounds are exact
    expect(stopRect(createStop('overview'), p)).toEqual({ x: 10, y: 20, w: 1090, h: 1080, rotation: 0 });
  });

  it('stopRect of an item stop whose item is gone falls back to the overview', () => {
    const p = createPresentation('t');
    p.items = [item('b', 0, 0, 100, 100)];
    expect(stopRect(createStop('item', 'missing'), p)).toEqual({ x: 0, y: 0, w: 100, h: 100, rotation: 0 });
  });
});

describe('cameraTransform', () => {
  it('maps the camera point to the viewport centre', () => {
    expect(cameraTransform({ x: 500, y: 250, zoom: 2, rotation: 30 }, 1000, 800)).toBe('translate(500px, 400px) rotate(-30deg) scale(2) translate(-500px, -250px)');
  });
});
