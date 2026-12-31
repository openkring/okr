/**
 * Hosts that may be embedded in an <iframe> — kept in sync with the CSP
 * `frame-src` in firebase.json. Editor-supplied iframe/video URLs are validated
 * against this allowlist before being trusted, to prevent stored XSS via a
 * `javascript:`/`data:` URL or an attacker-controlled host (security report H-3).
 */
export const ALLOWED_EMBED_HOSTS: readonly string[] = [
  'www.youtube.com', 'youtube.com',
  'www.youtube-nocookie.com', 'youtube-nocookie.com',
  'player.vimeo.com', 'vimeo.com',
  'www.openstreetmap.org', 'openstreetmap.org',
  'live.andermatt-sedrun-disentis.ch', // sc7 Ski Dashboard
  'www.siscontrol.ch', // sc7 Loipenbericht (SisControl map + trail report)
  'hlkf.panomax.com', // bkg Schiffscockpit (webcam and route map of the HANSEATIC inspiration)
  'experience.arcgis.com', // bkg Landungsstellen (Antarctic Treaty Secretariat: visited sites in Antarctica)
];

/**
 * Validate an editor-supplied embed URL.
 * @param url absolute URL to validate (e.g. a YouTube/Vimeo/OpenStreetMap embed)
 * @param allowedHosts host allowlist (defaults to {@link ALLOWED_EMBED_HOSTS})
 * @returns the normalized URL when it is an `https:` URL on an allowlisted host,
 *          otherwise `null`. Blocks `javascript:`, `data:`, `http:` and any host
 *          not on the allowlist.
 */
export function getSafeEmbedUrl(
  url: string | undefined | null,
  allowedHosts: readonly string[] = ALLOWED_EMBED_HOSTS,
): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (!allowedHosts.includes(parsed.hostname.toLowerCase())) return null;
  return parsed.toString();
}

/** a page the app ships itself: `src/assets/embed/<name>.html` of the app; no query, no dots, no other folder */
const OWN_EMBED_PATH = /^\/assets\/embed\/[a-z0-9-]+\.html$/;

/** Whether an iframe section shows a page that ships with the app (`/assets/embed/<name>.html`) and not another website. */
export function isOwnEmbedPath(url: string | undefined | null): boolean {
  return !!url && OWN_EMBED_PATH.test(url);
}

/** The address an iframe section may show: a page of the app itself or one on the embed allowlist ({@link getSafeEmbedUrl}), else `null`. */
export function getSafeFrameUrl(url: string | undefined | null): string | null {
  return url && isOwnEmbedPath(url) ? url : getSafeEmbedUrl(url);
}

/**
 * Validate a user-entered link (e.g. the `url` of a calevent) before it is rendered as a clickable
 * `href`. Ionic components (`ion-item`, `ion-button`) take `href` as a component input, so Angular's
 * URL sanitizer never sees it — a stored `javascript:`/`data:` link would run on click.
 * @param url the raw value; a bare host without scheme (`www.example.com`) is read as https
 * @returns the normalized `http:`/`https:` URL, otherwise `null`
 */
export function getSafeLinkUrl(url: string | undefined | null): string | null {
  const raw = String(url ?? '').trim();
  if (!raw) return null;
  const withScheme = /^[a-z][a-z\d+.-]*:/i.test(raw) ? raw : `https://${raw.replace(/^\/+/, '')}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  return parsed.toString();
}

/** The schemes an editor-supplied link may open. */
const SAFE_LINK_SCHEMES: readonly string[] = ['http', 'https', 'mailto', 'tel'];

/**
 * Whether an editor-supplied link (e.g. `ImageConfig.actionUrl`) may be handed to `Browser.open` / `window.open`: no scheme other than
 * http, https, mailto and tel, so a stored `javascript:` or `data:` link never runs. Nothing is normalised: empty, bare and relative
 * values are fine, as they cannot run anything. Control characters and backslashes are refused: browsers drop a tab or line break
 * inside a scheme and read a backslash as a slash. A value that is neither a string nor missing is refused.
 */
export function isSafeLinkTarget(url: unknown): boolean {
  if (url === undefined || url === null) return true;
  if (typeof url !== 'string') return false;
  // eslint-disable-next-line no-control-regex -- intentionally rejects control characters in URLs
  if (/[\\\u0000-\u001f\u007f]/.test(url.trim())) return false;
  const scheme = /^([a-z][a-z\d+.-]*):/i.exec(url.trim())?.[1];
  return scheme === undefined || SAFE_LINK_SCHEMES.includes(scheme.toLowerCase());
}

/**
 * Path prefixes that must never be turned into an in-app route by a deep link.
 * `/web/*` is the embedded static marketing site and `/__/*` are the Firebase
 * Auth action handlers (password reset, email verification) — both are plain
 * documents served by Hosting, not Angular routes. They are also excluded in
 * each app's `apple-app-site-association`, so iOS should not hand them over in
 * the first place; this is the second line of defence.
 */
export const DEEP_LINK_EXCLUDED_PREFIXES: readonly string[] = ['/web/', '/__/', '/.well-known/'];

/**
 * Translate the URL delivered by a Universal Link / App Link (Capacitor's
 * `appUrlOpen`, or `App.getLaunchUrl()` on a cold start) into the in-app route
 * to navigate to.
 *
 * Only ever returns a **relative** path, so the result can never be used to
 * navigate the app to a foreign origin: an attacker-supplied absolute URL is
 * reduced to its path or rejected outright.
 *
 * @param rawUrl the URL as handed over by the OS, e.g.
 *        `https://seeclub.org/album/xyz?p=2` or the custom scheme
 *        `org.bkaiser.scs://album/xyz`
 * @returns `pathname + search + hash` (always starting with `/`), or `null`
 *          when the URL is unusable, empty, or points at an excluded prefix.
 */
export function getDeepLinkPath(rawUrl: string | undefined | null): string | null {
  if (!rawUrl) return null;

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  let path: string;
  if (parsed.protocol === 'https:') {
    path = `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } else if (parsed.protocol === 'http:') {
    // never follow an unencrypted link into the app
    return null;
  } else {
    // custom scheme: `org.bkaiser.scs://album/xyz` parses with host `album`,
    // so reassemble the path from host + pathname instead of trusting pathname.
    const rest = rawUrl.slice(rawUrl.indexOf(':') + 1).replace(/^\/+/, '');
    path = rest ? `/${rest}` : '/';
  }

  return isNavigableInternalPath(path) ? path : null;
}

/**
 * Whether `path` is a relative route this app may navigate to.
 *
 * Rejects anything that could leave the app: a path not rooted at `/`, a
 * protocol-relative `//host` (which browsers resolve to a foreign origin), a
 * backslash variant of the same trick (`/\\host` — browsers normalise `\\` to `/`),
 * the bare root (no destination), and the non-Angular Hosting prefixes.
 */
function isNavigableInternalPath(path: string): boolean {
  if (!path.startsWith('/')) return false;
  if (path === '/') return false;
  if (path.startsWith('//') || path.startsWith('/\\')) return false;
  return !DEEP_LINK_EXCLUDED_PREFIXES.some((prefix) => path.startsWith(prefix));
}

/**
 * Validate a `returnUrl` carried through the login round-trip.
 *
 * `isAuthenticatedGuard` puts the route the user actually asked for into the
 * login URL so that signing in resumes there instead of dumping them on the
 * dashboard. That value comes back through the address bar, so it is
 * attacker-controllable: an open `returnUrl` would let a crafted login link
 * bounce a freshly authenticated user to a foreign origin. Only a relative
 * in-app route survives.
 *
 * @param returnUrl the raw query-parameter value (already URL-decoded by Angular)
 * @returns the path to resume at, or `null` when the caller should fall back to
 *          the configured `rootUrl`
 */
export function getSafeReturnUrl(returnUrl: string | undefined | null): string | null {
  if (!returnUrl) return null;
  return isNavigableInternalPath(returnUrl) ? returnUrl : null;
}

/**
 * The url `isAuthenticatedGuard` may carry as `returnUrl`, without one-time secrets: the fragment is dropped
 * (the OAuth return of the Google-Dokumente page puts a grant code there) and so is a `grant` query
 * parameter. A secret in `returnUrl` would sit in the login page's address bar, the history and error
 * breadcrumbs.
 */
export function stripReturnUrlSecrets(url: string): string {
  const noFragment = url.split('#')[0];
  const q = noFragment.indexOf('?');
  if (q < 0) return noFragment;
  const params = noFragment.slice(q + 1).split('&').filter((p) => p !== '' && p.split('=')[0] !== 'grant');
  const path = noFragment.slice(0, q);
  return params.length ? `${path}?${params.join('&')}` : path;
}

/** Project-wide Firebase Hosting site suffix (same as FIREBASE_HOSTING_SUFFIX in @okr/aoc-util). */
const HOSTING_SUFFIX = '54aef';

/**
 * The tenant app's public origin (no trailing slash), derived from `AppConfig.appDomain` the
 * same way the alias functions derive it (`apps/functions/src/alias/tenant-domains.ts`): the app
 * lives on `app.<apex>`, and `appDomain` is stored as either the apex or the `app.` form. Without
 * a domain the Firebase Hosting default `https://<tenantId>-app-<suffix>.web.app`.
 */
export function publicAppOrigin(appDomain: string | undefined | null, tenantId: string): string {
  const host = String(appDomain ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/?#].*$/, '');
  if (host) return `https://app.${host.startsWith('app.') ? host.slice(4) : host}`;
  return `https://${tenantId}-app-${HOSTING_SUFFIX}.web.app`;
}

/**
 * The tenant's public website origin (no trailing slash), derived from `AppConfig.appDomain` by the
 * DNS rule (see the `dns` skill): the app lives on `app.<apex>`, the website on the apex itself. A
 * tenant still on its Firebase Hosting default (`<tenant>-app-<suffix>.web.app`) has its website on
 * the sibling site `<tenant>-website-<suffix>.web.app`; so has a tenant without any domain.
 */
export function publicWebsiteOrigin(appDomain: string | undefined | null, tenantId: string): string {
  const host = String(appDomain ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/?#].*$/, '');
  if (!host) return `https://${tenantId}-website-${HOSTING_SUFFIX}.web.app`;
  const hostingDefault = host.match(new RegExp(`^(.+)-app-${HOSTING_SUFFIX}\\.web\\.app$`));
  if (hostingDefault) return `https://${hostingDefault[1]}-website-${HOSTING_SUFFIX}.web.app`;
  return `https://${host.startsWith('app.') ? host.slice(4) : host}`;
}

/**
 * Whether `origin` is a real web origin other people can open. Native builds are served from
 * `capacitor://localhost` (iOS) and `https://localhost` without a port (Android); a link built on
 * those is useless to everyone else. `http://localhost:4200` (dev serve) counts as web.
 */
export function isWebOrigin(origin: string | undefined | null): boolean {
  try {
    const u = new URL(String(origin ?? ''));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    return !(u.protocol === 'https:' && u.hostname === 'localhost' && u.port === '');
  } catch {
    return false;
  }
}

/** The origin to put into a shareable link: the page's own origin on the web, else the public app origin. */
export function resolveAppOrigin(publicOrigin: string, locationOrigin: string | undefined | null): string {
  return isWebOrigin(locationOrigin) ? String(locationOrigin) : publicOrigin;
}

/** Origins a pasted/received app link may carry: the link origin, the public origin and the page's own. */
export function appLinkOrigins(publicOrigin: string, locationOrigin: string | undefined | null): string[] {
  return [...new Set([resolveAppOrigin(publicOrigin, locationOrigin), publicOrigin, String(locationOrigin ?? '')].filter(o => o !== ''))];
}

/**
 * Is `url` a file of the app's OWN Firebase Storage bucket — the only kind of URL the in-app PDF viewer
 * frames? https, and either a Firebase download URL (`firebasestorage.googleapis.com/v0/b/<bucket>/o/…`)
 * or a GCS URL (`storage.googleapis.com/<bucket>/…`). Another bucket on the same hosts is refused, so a
 * stored url can never frame foreign content.
 */
export function isOwnStorageUrl(url: string | undefined | null, bucket: string | undefined | null): boolean {
  if (!url || !bucket) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) return false;
  const b = encodeURIComponent(bucket);
  if (parsed.hostname === 'firebasestorage.googleapis.com') return parsed.pathname.startsWith(`/v0/b/${b}/o/`);
  if (parsed.hostname === 'storage.googleapis.com') return parsed.pathname.startsWith(`/${b}/`);
  return false;
}
