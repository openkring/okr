/**
 * Footprint position and route from photo GPS (spec 1.113 §6.2, §6.3). `takenAt` is the local
 * wall-clock time stored in the photo ('yyyy-MM-ddTHH:mm:ss'), so it sorts as a string.
 * A photo at exactly 0/0 carries a placeholder, not a position.
 */
export interface PhotoPosition { takenAt?: string; latitude?: number; longitude?: number }

function hasPosition(p: PhotoPosition): p is PhotoPosition & { latitude: number; longitude: number } {
  return Number.isFinite(p.latitude) && Number.isFinite(p.longitude) && !(p.latitude === 0 && p.longitude === 0);
}

/** Time order; a photo without a date (spec §6.2: «the first photo with GPS») comes after the dated ones. */
function byTime(photos: PhotoPosition[]) {
  const key = (p: PhotoPosition) => (p.takenAt && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(p.takenAt) ? p.takenAt : '\uffff');
  return photos.filter(hasPosition).sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/** The position of the earliest photo with GPS. */
export function footprintPosition(photos: PhotoPosition[]): { latitude: number; longitude: number } | undefined {
  const [first] = byTime(photos);
  return first ? { latitude: first.latitude, longitude: first.longitude } : undefined;
}

/** All photo positions as [lat, lon], in time order. */
export function routePoints(photos: PhotoPosition[]): [number, number][] {
  return byTime(photos).map((p) => [p.latitude, p.longitude]);
}

/**
 * The position of a footprint's main photo (1.234): the first photo with GPS in section order — the hero's cover
 * first, as `keys` come hero first — else the earliest photo with GPS among all of them.
 */
export function mainPhotoPosition(keys: string[], photos: Map<string, PhotoPosition>): { latitude: number; longitude: number } | undefined {
  for (const key of keys) {
    const photo = photos.get(key);
    if (photo && hasPosition(photo)) return { latitude: photo.latitude, longitude: photo.longitude };
  }
  return footprintPosition(keys.map((k) => photos.get(k)).filter((p): p is PhotoPosition => !!p));
}

/**
 * Coordinates typed or pasted as «lat, lng» (1.234): a comma, semicolon or space between the two, a decimal point or
 * comma inside each («47.2161, 8.7012», «47,2161; 8,7012», «47.2161 8.7012»). Undefined unless both are in range.
 */
export function parseCoordinates(text: string): { latitude: number; longitude: number } | undefined {
  const match = /^\s*(-?\d{1,3}(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:[.,]\d+)?)\s*$/.exec(text ?? '');
  if (!match) return undefined;
  const latitude = Number(match[1].replace(',', '.'));
  const longitude = Number(match[2].replace(',', '.'));
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return undefined;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return undefined;
  return { latitude, longitude };
}

/** «47.21610, 8.70120»: what the coordinates prompt shows, five decimals (about a metre). */
export function formatCoordinates(latitude: number, longitude: number): string {
  return `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
}
