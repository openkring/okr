import type { HeroZoomMap } from './hero-zoom-map';

/**
 * Loads the zoom hero's map component (and with it MapLibre and its stylesheet) on demand. The hero section imports only this
 * file statically and creates the component by hand, so the library never joins an app's start bundle (lazy-loading skill, pattern A).
 */
export async function loadHeroZoomMap(): Promise<typeof HeroZoomMap> {
  return (await import('./hero-zoom-map')).HeroZoomMap;
}
