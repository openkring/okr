/**
 * The world land outline (Natural Earth 1:110m, `world-outline.ts`) as one SVG path in an equirectangular projection
 * (x = lng + 180, y = 90 − lat, viewBox 0 0 360 180). Loaded on demand: the path is about 54 kB and stays out of every
 * eager chunk. The schematic map of «Offline-Karten verwalten» draws it as is; the route map draws it as the land beneath
 * every tile layer (`landRings`), so there is always a map, offline and at every zoom.
 */
export async function loadWorldOutline(): Promise<string> {
  return (await import('./world-outline')).WORLD_OUTLINE_PATH;
}

/**
 * The outline's closed rings as [lat, lng] points («M x y x y … Z» per ring). Rings with fewer than three points are
 * dropped (they enclose nothing).
 */
export function landRings(path: string): [number, number][][] {
  const rings: [number, number][][] = [];
  for (const part of path.split(/[MZ]/)) {
    const numbers = part.trim().split(/\s+/).filter((t) => t !== '').map(Number);
    const ring: [number, number][] = [];
    for (let i = 0; i + 1 < numbers.length; i += 2) {
      const [x, y] = [numbers[i], numbers[i + 1]];
      if (Number.isFinite(x) && Number.isFinite(y)) ring.push([90 - y, x - 180]);
    }
    if (ring.length >= 3) rings.push(ring);
  }
  return rings;
}
