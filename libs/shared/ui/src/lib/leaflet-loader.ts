/**
 * Leaflet's own stylesheet, built by every app as the non-injected style bundle `leaflet.css`
 * (`{ "bundleName": "leaflet", "inject": false }` in project.json). It is linked on first use
 * instead of at startup: only the map components need it, and it cost every app ~3 KB gzip of
 * CSS on first paint.
 */
const LEAFLET_STYLESHEET = 'leaflet.css';

let stylesLoaded: Promise<void> | undefined;

/**
 * Links leaflet.css once and resolves when it has loaded — or failed, so a missing stylesheet
 * leaves a badly styled map rather than none. Resolved relative to the document's base href.
 */
export function loadLeafletStyles(): Promise<void> {
  if (typeof document === 'undefined') return Promise.resolve();
  stylesLoaded ??= new Promise<void>(resolve => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = LEAFLET_STYLESHEET;
    link.onload = () => resolve();
    link.onerror = () => resolve();
    document.head.appendChild(link);
  });
  return stylesLoaded;
}

/** The leaflet module, with its stylesheet loaded. Use it instead of a bare `import('leaflet')`. */
export async function loadLeaflet(): Promise<typeof import('leaflet')> {
  const [mod] = await Promise.all([import('leaflet'), loadLeafletStyles()]);
  return mod;
}
