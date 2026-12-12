/**
 * The flight of the zoom hero (spec 1.216): from the globe over an overview to the chosen location. Pure and Angular-free, so the
 * website (plain JS) and the app compute the same camera views from one location. The constants are those of the first flight
 * (SilCrest 7, apps/sc7-website/assets/flyover.js).
 */

export const ZOOM_DEFAULTS = { zoom: 16.4, pitch: 62, bearing: -25 } as const;

/** a camera view; `center` is [lng, lat] (MapLibre order) */
export interface CameraView {
  center: [number, number];
  zoom: number;
  pitch: number;
  bearing: number;
}

export interface ZoomFlightPlan {
  start: CameraView;
  overview: CameraView & { speed: number; curve: number };
  final: CameraView & { durationMs: number };
  orbitDegPerFrame: number;
}

const START: CameraView = { center: [-20, 32], zoom: 1.4, pitch: 0, bearing: 0 };
/** the overview centre lies this far from the location ([lng, lat]) */
const OVERVIEW_OFFSET: [number, number] = [0.0467, -0.0104];

/** a finite number, else the fallback (NaN / ±Infinity from user data never reach the camera) */
const finite = (v: number | undefined, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n));

function normaliseBearing(bearing: number): number {
  if (bearing >= -180 && bearing <= 180) return bearing;
  const b = ((((bearing + 180) % 360) + 360) % 360) - 180;
  return b === -180 ? 180 : b;
}

export function zoomFlightPlan(p: { latitude: number; longitude: number; zoom?: number; pitch?: number; bearing?: number }): ZoomFlightPlan {
  const target: [number, number] = [p.longitude, p.latitude];
  return {
    start: { ...START, center: [...START.center] },
    overview: {
      center: [p.longitude + OVERVIEW_OFFSET[0], p.latitude + OVERVIEW_OFFSET[1]],
      zoom: 11.2,
      pitch: 40,
      bearing: -15,
      speed: 0.55,
      curve: 1.7,
    },
    final: {
      center: target,
      zoom: clamp(finite(p.zoom, ZOOM_DEFAULTS.zoom), 1, 19),
      pitch: clamp(finite(p.pitch, ZOOM_DEFAULTS.pitch), 0, 80),
      bearing: normaliseBearing(finite(p.bearing, ZOOM_DEFAULTS.bearing)),
      durationMs: 6500,
    },
    orbitDegPerFrame: 0.04,
  };
}
