import { describe, expect, it } from 'vitest';
// the barrel pulls Angular in (JIT fails in this Node-only lib) and no deep alias exists, so the parity spec reads the file itself
// eslint-disable-next-line @nx/enforce-module-boundaries
import { zoomFlightPlan as original } from '../../../../../shared/util-core/src/lib/zoom-flight.util';

import { zoomFlightPlan } from './zoom-flight';

describe('render zoomFlightPlan twin', () => {
  it.each([
    [{ latitude: 46.67, longitude: 8.74 }],
    [{ latitude: -33.9, longitude: 151.2, zoom: 12, pitch: 30, bearing: 190 }],
    [{ latitude: 0.5, longitude: -0.5, zoom: NaN, pitch: Infinity, bearing: -180 }],
    [{ latitude: 10, longitude: 10, zoom: 99, pitch: -4, bearing: 721 }],
  ])('equals the util-core plan for %j', (p) => {
    expect(zoomFlightPlan(p)).toEqual(original(p));
  });
});
