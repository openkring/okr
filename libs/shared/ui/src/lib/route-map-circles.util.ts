import type { RouteCircle } from './route-map';

/** Largest first: each circle is drawn over the ones before, so a small one stays tappable. */
export function circleDrawOrder(circles: RouteCircle[]): RouteCircle[] {
  return [...circles].sort((a, b) => b.radius - a.radius);
}

/** Changes only when the places do, not with their order, size or texts; empty without circles. */
export function circleFitKey(circles: RouteCircle[]): string {
  return circles.map((c) => `${c.lat},${c.lng}`).sort().join(';');
}
