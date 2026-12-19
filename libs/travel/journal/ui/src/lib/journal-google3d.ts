import type { Map3dCamera, Map3dPoint } from '@okr/travel-journal-util';

/**
 * Loads Google's 3D map on demand. The Maps JavaScript API may be on the page already (the Capacitor plugin of the CMS map
 * section and the Logbuch): it loads only once, so an existing one is used as it is. The types cover what the journal uses.
 */
export interface Google3dMap extends HTMLElement, Map3dCamera {
  mode: 'SATELLITE' | 'HYBRID';
  flyCameraTo(options: { endCamera: Map3dCamera; durationMillis: number }): void;
  stopCameraAnimation(): void;
}
type AltitudeMode = 'CLAMP_TO_GROUND' | 'RELATIVE_TO_GROUND';
export interface Google3dLibrary {
  Map3DElement: new (options: Map3dCamera & { mode: Google3dMap['mode'] }) => Google3dMap;
  Polyline3DElement: new (options: {
    path: Map3dPoint[]; strokeColor: string; outerColor: string; strokeWidth: number; outerWidth: number; altitudeMode: AltitudeMode;
    drawsOccludedSegments: boolean; geodesic: boolean;
  }) => HTMLElement;
  Marker3DInteractiveElement: new (options: {
    position: Map3dPoint & { altitude: number }; altitudeMode: AltitudeMode; extruded: boolean; label: string;
  }) => HTMLElement;
}
interface GoogleMaps { importLibrary?(name: 'maps3d'): Promise<Google3dLibrary> }
type GoogleWindow = Window & { google?: { maps?: GoogleMaps }; okrGoogleMapsReady?: () => void };

/** A Wi-Fi without internet must not leave the view loading for minutes. */
const LOAD_TIMEOUT_MS = 20_000;
let loading: Promise<void> | undefined;

/** One script tag; a failure removes it, so opening the view again tries again. */
function loadScript(win: GoogleWindow, apiKey: string, language: string): Promise<void> {
  loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    win.okrGoogleMapsReady = resolve;
    script.src = `https://maps.googleapis.com/maps/api/js?${new URLSearchParams({
      key: apiKey, v: 'weekly', loading: 'async', language, callback: 'okrGoogleMapsReady',
    })}`;
    script.onerror = () => {
      script.remove();
      loading = undefined;
      reject(new Error('Google Maps could not be loaded'));
    };
    document.head.appendChild(script);
  });
  return loading;
}

export async function loadGoogle3d(apiKey: string, language: string): Promise<Google3dLibrary> {
  const win = window as GoogleWindow;
  const load = async (): Promise<Google3dLibrary> => {
    if (!win.google?.maps?.importLibrary) await loadScript(win, apiKey, language);
    const maps = win.google?.maps;
    if (!maps?.importLibrary) throw new Error('Google Maps has no library loader');
    return maps.importLibrary('maps3d');
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Google Maps did not answer')), LOAD_TIMEOUT_MS);
  });
  try {
    return await Promise.race([load(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
