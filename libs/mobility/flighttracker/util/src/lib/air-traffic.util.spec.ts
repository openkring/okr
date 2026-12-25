import { describe, expect, it } from 'vitest';

import { airTrafficCell, isSameCell } from './air-traffic.util';

describe('airTrafficCell', () => {
  it('snaps nearby positions to the same grid point', () => {
    expect(airTrafficCell(46.8, 8.2)).toEqual({ lat: 46, lng: 8 });
    expect(airTrafficCell(46.2, 7.6)).toEqual({ lat: 46, lng: 8 });
    expect(airTrafficCell(-23.4, -46.5)).toEqual({ lat: -24, lng: -46 });
  });

  it('keeps the result a valid position', () => {
    expect(airTrafficCell(90, 180)).toEqual({ lat: 88, lng: -180 });
    expect(airTrafficCell(-90, 368)).toEqual({ lat: -88, lng: 8 });
    expect(airTrafficCell(0, -352)).toEqual({ lat: 0, lng: 8 });
    expect(Object.is(airTrafficCell(-0.4, 0)?.lat, 0)).toBe(true);
  });

  it('refuses anything that is no position', () => {
    expect(airTrafficCell(NaN, 8)).toBeUndefined();
    expect(airTrafficCell('46', 8)).toBeUndefined();
    expect(airTrafficCell(undefined, undefined)).toBeUndefined();
  });
});

describe('isSameCell', () => {
  it('compares by value and is false for a missing cell', () => {
    expect(isSameCell({ lat: 46, lng: 8 }, { lat: 46, lng: 8 })).toBe(true);
    expect(isSameCell({ lat: 46, lng: 8 }, { lat: 46, lng: 10 })).toBe(false);
    expect(isSameCell(undefined, undefined)).toBe(false);
  });
});
