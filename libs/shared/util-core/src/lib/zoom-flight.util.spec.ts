import { describe, expect, it } from 'vitest';

import { ZOOM_DEFAULTS, zoomFlightPlan } from './zoom-flight.util';

const HOUSE = { latitude: 46.6703882676859, longitude: 8.743318454071005 };

describe('zoomFlightPlan', () => {
  it('starts on the globe', () => {
    expect(zoomFlightPlan(HOUSE).start).toEqual({ center: [-20, 32], zoom: 1.4, pitch: 0, bearing: 0 });
  });

  it('ends on the location with the defaults', () => {
    expect(ZOOM_DEFAULTS).toEqual({ zoom: 16.4, pitch: 62, bearing: -25 });
    expect(zoomFlightPlan(HOUSE).final).toEqual({ center: [8.743318454071005, 46.6703882676859], zoom: 16.4, pitch: 62, bearing: -25, durationMs: 6500 });
  });

  it('flies over an overview offset from the location', () => {
    const { overview } = zoomFlightPlan(HOUSE);
    expect(overview).toMatchObject({ zoom: 11.2, pitch: 40, bearing: -15, speed: 0.55, curve: 1.7 });
    expect(overview.center[0]).toBeCloseTo(8.743318454071005 + 0.0467, 9);
    expect(overview.center[1]).toBeCloseTo(46.6703882676859 - 0.0104, 9);
  });

  it('orbits 0.04 degrees a frame', () => {
    expect(zoomFlightPlan(HOUSE).orbitDegPerFrame).toBe(0.04);
  });

  it('takes the stored view', () => {
    expect(zoomFlightPlan({ ...HOUSE, zoom: 15, pitch: 30, bearing: 10 }).final).toMatchObject({ zoom: 15, pitch: 30, bearing: 10 });
  });

  it('clamps out-of-range values', () => {
    expect(zoomFlightPlan({ ...HOUSE, zoom: 40, pitch: 99 }).final).toMatchObject({ zoom: 19, pitch: 80 });
    expect(zoomFlightPlan({ ...HOUSE, zoom: 0, pitch: -5 }).final).toMatchObject({ zoom: 1, pitch: 0 });
  });

  it('normalises the bearing into -180..180', () => {
    expect(zoomFlightPlan({ ...HOUSE, bearing: 270 }).final.bearing).toBe(-90);
    expect(zoomFlightPlan({ ...HOUSE, bearing: -270 }).final.bearing).toBe(90);
    expect(zoomFlightPlan({ ...HOUSE, bearing: 180 }).final.bearing).toBe(180);
    expect(zoomFlightPlan({ ...HOUSE, bearing: 0 }).final.bearing).toBe(0);
  });

  describe('non-finite and wrapped inputs', () => {
    it('falls back to the defaults for NaN and Infinity', () => {
      const f = zoomFlightPlan({ ...HOUSE, zoom: NaN, pitch: Infinity, bearing: -Infinity }).final;
      expect([f.zoom, f.pitch, f.bearing]).toEqual([ZOOM_DEFAULTS.zoom, ZOOM_DEFAULTS.pitch, ZOOM_DEFAULTS.bearing]);
      expect(zoomFlightPlan({ ...HOUSE, bearing: NaN }).final.bearing).toBe(-25);
    });

    it('wraps a bearing into -180..180', () => {
      expect(zoomFlightPlan({ ...HOUSE, bearing: 190 }).final.bearing).toBe(-170);
      expect(zoomFlightPlan({ ...HOUSE, bearing: -180 }).final.bearing).toBe(-180);
      expect(zoomFlightPlan({ ...HOUSE, bearing: 180 }).final.bearing).toBe(180);
    });
  });
});
