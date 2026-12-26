/** The internal pages a travel journal lists for its guests. Pure; the client and the server share it. */
export const GUEST_PAGES_MAX = 20;

/** The menu segment of a page address that names none. */
const DEFAULT_MENU = 'c-contentpage';

// One plain path segment that is also a Firestore document id: no slash, backslash, percent sign, query or hash,
// no whitespace or control character, not dots only, not the reserved `__…__`, at most 200 characters. No `;`, `(`
// or `)` either: the Angular router reads them as its own syntax.
const SEGMENT = /^(?!\.+$)(?!__.*__$)[^/\\%?#;()\p{C}\p{Z}]{1,200}$/u;

/** The origin of an http(s) address without userinfo, else undefined. */
function originOf(address: string): string | undefined {
  if (!/^https?:\/\/[^/]/i.test(address)) return undefined;
  try {
    const url = new URL(address);
    return url.username === '' && url.password === '' ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

/** '/private/<key>/<menu>' or '/public/<key>/<menu>' of an internal page, or undefined. */
export function guestPagePath(address: string, appOrigins: string[]): string | undefined {
  if (typeof address !== 'string') return undefined;
  let path = address.trim();
  // a URL parser drops tabs and line breaks and reads a backslash as a slash: refuse instead of guessing
  if (/[\\\p{Cc}]/u.test(path)) return undefined;
  if (!path.startsWith('/')) {
    const origin = originOf(path);
    if (!origin || !appOrigins.some((o) => originOf(o) === origin)) return undefined;
    // cut from the raw text, not `url.pathname`: the parser would resolve `..`
    path = path.replace(/^https?:\/\/[^/?#]+/i, '');
  }
  // `//host/…` splits into an empty area and is refused below
  const [root, area, key, menu = DEFAULT_MENU, ...rest] = path.split(/[?#]/)[0].replace(/\/+$/, '').split('/');
  if (root !== '' || (area !== 'private' && area !== 'public') || rest.length > 0) return undefined;
  if (key === undefined || !SEGMENT.test(key) || !SEGMENT.test(menu)) return undefined;
  return `/${area}/${key}/${menu}`;
}

/** The page key of an internal page path, or undefined. */
export function guestPageKey(path: string): string | undefined {
  return guestPagePath(path, [])?.split('/')[2];
}

/** Valid paths only, one per page key, at most GUEST_PAGES_MAX. For the client and the server. */
export function guestPagePaths(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const byKey = new Map<string, string>();
  for (const item of value) {
    const path = guestPagePath(item as string, []);
    const key = path?.split('/')[2];
    if (path && key && !byKey.has(key)) byKey.set(key, path);
  }
  return [...byKey.values()].slice(0, GUEST_PAGES_MAX);
}
