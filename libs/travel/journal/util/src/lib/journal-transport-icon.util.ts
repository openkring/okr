import type { TransportMode } from '@okr/shared-models';

import type { FlyTimeline } from './journal-flyover.util';

/**
 * The icon of each transport mode («Unterwegs mit»), as a name in the `icons` set of the icon repository. Modes without a
 * fitting icon there (on foot, ski, motorbike) have none and are drawn without one.
 */
export const TRANSPORT_ICONS: Partial<Record<TransportMode, string>> = {
  plane: 'airplane', ship: 'boat', bus: 'bus', train: 'train', car: 'car', bike: 'bicycle', row: 'rowing_1x_side',
};

/** The icon name of a transport mode; '' for none or a mode without an icon. */
export function transportIconOf(mode: TransportMode | '' | undefined): string {
  return (mode && TRANSPORT_ICONS[mode]) || '';
}

const SVG_UTF8 = 'data:image/svg+xml;utf8,';

/**
 * An icon URL usable as an `<img>` source: a bundled icon is a raw `data:image/svg+xml;utf8,<svg …>` URL (fine for
 * ion-icon), where a `#` (a colour) would end the URL for an image, so its payload is percent-encoded. Others unchanged.
 */
export function iconImageSrc(url: string): string {
  return url.startsWith(SVG_UTF8) ? SVG_UTF8 + encodeURIComponent(url.slice(SVG_UTF8.length)) : url;
}

/** A transport icon on a leg of the route: where to draw it, which mode, and whether the leg is still planned. */
export interface LegIcon { lat: number; lng: number; transport: TransportMode; icon: string; planned: boolean }

const MAX_LAT = 85.05112878; // Web Mercator's limit
const toY = (lat: number): number => Math.log(Math.tan(Math.PI / 4 + (Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI) / 360));
const toLat = (y: number): number => (Math.atan(Math.exp(y)) - Math.PI / 4) * (360 / Math.PI);

/**
 * The point halfway along a path of `[lng, lat]`, measured as the maps draw it: straight segments in Web Mercator.
 * Undefined for an empty path.
 */
export function pathMidpoint(path: [number, number][]): [number, number] | undefined {
  if (path.length === 0) return undefined;
  const flat = path.map(([lng, lat]): [number, number] => [(lng * Math.PI) / 180, toY(lat)]);
  const lengths = flat.slice(1).map((p, i) => Math.hypot(p[0] - flat[i][0], p[1] - flat[i][1]));
  let left = lengths.reduce((a, b) => a + b, 0) / 2;
  for (let i = 0; i < lengths.length; i++) {
    if (left <= lengths[i] && lengths[i] > 0) {
      const t = left / lengths[i];
      const x = flat[i][0] + (flat[i + 1][0] - flat[i][0]) * t;
      const y = flat[i][1] + (flat[i + 1][1] - flat[i][1]) * t;
      return [(x * 180) / Math.PI, toLat(y)];
    }
    left -= lengths[i];
  }
  return path[path.length - 1];
}

/**
 * How a map draws a leg, so its icon lands on the line: `path` the leg's path as is (the flyover: arcs for flights,
 * the photos in between); `straight-flights` a flight as a straight line between its ends (the Leaflet route map, whose
 * route runs through the photos); `straight` every leg straight from stop to stop (the book's overview map).
 */
export type LegLine = 'path' | 'straight-flights' | 'straight';

/**
 * One icon per leg of the flight whose destination says how the travellers got there (1.234 follow-up), halfway
 * along the leg as the map draws it; legs without a transport, or with one that has no icon, get none. Planned legs
 * are marked.
 */
export function legIconsOf(timeline: FlyTimeline | undefined, line: LegLine = 'path'): LegIcon[] {
  if (!timeline) return [];
  return timeline.legs.flatMap((leg) => {
    const icon = transportIconOf(leg.transport);
    if (!icon || !leg.transport) return [];
    const straight = leg.path.length > 1 && (line === 'straight' || (line === 'straight-flights' && leg.transport === 'plane'));
    const mid = pathMidpoint(straight ? [leg.path[0], leg.path[leg.path.length - 1]] : leg.path);
    return mid ? [{ lng: mid[0], lat: mid[1], transport: leg.transport, icon, planned: !!leg.planned }] : [];
  });
}
