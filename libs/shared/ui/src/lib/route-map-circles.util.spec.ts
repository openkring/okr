import { describe, expect, it } from 'vitest';

import { circleDrawOrder, circleFitKey } from './route-map-circles.util';

const circle = (lat: number, lng: number, radius: number) => ({ lat, lng, radius, label: `${lat}/${lng}` });

describe('circleDrawOrder', () => {
  it('puts the largest first, so that small circles lie on top', () => {
    const circles = [circle(1, 1, 5), circle(2, 2, 20), circle(3, 3, 10)];
    expect(circleDrawOrder(circles).map((c) => c.radius)).toEqual([20, 10, 5]);
  });

  it('leaves the given array as it is', () => {
    const circles = [circle(1, 1, 5), circle(2, 2, 20)];
    circleDrawOrder(circles);
    expect(circles.map((c) => c.radius)).toEqual([5, 20]);
  });
});

describe('circleFitKey', () => {
  it('is empty without circles', () => {
    expect(circleFitKey([])).toBe('');
  });

  it('stays the same for the same places in a new array, another order or other sizes', () => {
    const key = circleFitKey([circle(1, 2, 5), circle(3, 4, 10)]);
    expect(circleFitKey([circle(3, 4, 30), circle(1, 2, 8)])).toBe(key);
  });

  it('changes when a place is added or moves', () => {
    const key = circleFitKey([circle(1, 2, 5)]);
    expect(circleFitKey([circle(1, 2, 5), circle(3, 4, 5)])).not.toBe(key);
    expect(circleFitKey([circle(1, 3, 5)])).not.toBe(key);
  });
});
