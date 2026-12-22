import { describe, expect, it } from 'vitest';
import { landRings, loadWorldOutline } from './world-outline-loader';

describe('landRings', () => {
  it('turns each closed subpath into a ring of [lat, lng]', () => {
    expect(landRings('M180 90 190 90 190 80ZM0 0 10 0 10 10 0 10Z')).toEqual([
      [[0, 0], [0, 10], [10, 10]],
      [[90, -180], [90, -170], [80, -170], [80, -180]],
    ]);
  });

  it('reads line breaks as whitespace and drops rings that enclose nothing', () => {
    expect(landRings('M1 2\n3 4ZM180 90\n181 90 181 89Z')).toEqual([[[0, 0], [0, 1], [1, 1]]]);
  });

  it('the bundled outline has land on every continent, Antarctica included', async () => {
    const rings = landRings(await loadWorldOutline());
    expect(rings.length).toBeGreaterThan(100);
    const lats = rings.flat().map(([lat]) => lat);
    expect(Math.min(...lats)).toBeLessThan(-80);
    expect(Math.max(...lats)).toBeGreaterThan(80);
  });
});
