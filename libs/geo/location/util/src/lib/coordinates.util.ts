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
