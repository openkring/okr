import { Capacitor } from '@capacitor/core';

type MapsServices = { gmapKey?: string; gmapIosKey?: string } | undefined;

let bundleId: Promise<string> | undefined;

/**
 * True in an iOS app with its own Google Maps key. The WebView of an iOS app sends no referrer, so Google cannot match
 * it against the websites of `gmapKey`; the iOS key is matched by the app's bundle id instead.
 */
export function usesIosMapsKey(services: MapsServices): boolean {
  return Capacitor.getPlatform() === 'ios' && !!services?.gmapIosKey;
}

/** The key for native Google maps (`GoogleMap.create`) and the Map Tiles API. Not for the Maps JavaScript API (`gmapKey`). */
export function googleMapsKey(services: MapsServices): string {
  return (usesIosMapsKey(services) ? services?.gmapIosKey : services?.gmapKey) ?? '';
}

/** Headers of every Map Tiles request: the bundle id the iOS key is restricted to, nothing elsewhere. */
export async function googleMapsHeaders(services: MapsServices): Promise<Record<string, string>> {
  if (!usesIosMapsKey(services)) return {};
  bundleId ??= import('@capacitor/app').then(({ App }) => App.getInfo()).then((info) => info.id);
  return { 'X-Ios-Bundle-Identifier': await bundleId };
}
