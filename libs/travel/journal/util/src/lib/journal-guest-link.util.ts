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

// ---------------------------------------------------------------- links in a page, as a guest gets them

/** What the links of a page are compared with. `guestPath` = '/g/<journal>/<code>', `pageKeys` = the pages the guest may open. */
export interface GuestLinkContext { guestPath: string; pageKeys: string[]; appOrigins: string[] }

/** By value: a new object with the same content leaves a drawn page as it is. */
export function sameGuestLinks(a: GuestLinkContext, b: GuestLinkContext): boolean {
  return JSON.stringify([a.guestPath, a.pageKeys, a.appOrigins]) === JSON.stringify([b.guestPath, b.pageKeys, b.appOrigins]);
}

/** The host name without the dot that a full DNS name may end with. */
const hostNameOf = (url: URL): string => url.hostname.replace(/\.+$/, '');

/**
 * Whether an address, given by its origin, is one of the app's own. For an own https origin the host name decides, with any
 * scheme and port; an own http origin is a development server: several of them share `localhost`, so its port counts.
 */
function isOwnOrigin(origin: string, appOrigins: string[]): boolean {
  const url = new URL(origin);
  return appOrigins.some((o) => {
    const own = originOf(o);
    if (!own) return false;
    const app = new URL(own);
    return hostNameOf(url) === hostNameOf(app) && (app.protocol === 'https:' || url.port === app.port);
  });
}

/**
 * The address a link gets for a guest; undefined = only its text remains. Into the app lead a listed page and the journal
 * itself, everything else of the app needs an account. Web addresses, mail and phone stay; any other scheme is refused.
 * An address that is already a guest link stays as it is.
 */
export function guestLinkTarget(href: string, ctx: GuestLinkContext): string | undefined {
  const address = typeof href === 'string' ? href.trim() : '';
  // a URL parser drops tabs and line breaks and reads a backslash as a slash: refuse instead of guessing
  if (address === '' || /[\\\p{Cc}]/u.test(address)) return undefined;
  if (/^(mailto|tel):/i.test(address)) return address;
  let path = address;
  if (!path.startsWith('/')) {
    const origin = originOf(address);
    if (!origin) return undefined;
    if (!isOwnOrigin(origin, ctx.appOrigins)) return address;
    path = address.replace(/^https?:\/\/[^/?#]+/i, '');
  }
  const pageLink = (key: string) => `${ctx.guestPath}?page=${encodeURIComponent(key)}`;
  if (path === ctx.guestPath || ctx.pageKeys.some((key) => path === pageLink(key))) return path;
  const pageKey = guestPageKey(path);
  if (pageKey !== undefined) return ctx.pageKeys.includes(pageKey) ? pageLink(pageKey) : undefined;
  const plain = path.split(/[?#]/)[0].replace(/\/+$/, '');
  return plain === '/journal' || plain === `/journal/${ctx.guestPath.split('/')[2]}` ? ctx.guestPath : undefined;
}

/** The links of a page's html for a guest: a dead link keeps its text and formatting, an external one opens a new tab. Browser only. */
export function rewriteGuestHtml(html: string, ctx: GuestLinkContext): string {
  if (!/<a(rea)?[\s>/]/i.test(html)) return html;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const link of doc.querySelectorAll('a, area')) {
    const target = guestLinkTarget(link.getAttribute('href') ?? '', ctx);
    if (target === undefined) {
      link.replaceWith(...link.childNodes);
      continue;
    }
    link.setAttribute('href', target);
    link.removeAttribute('target');
    link.removeAttribute('rel');
    if (/^https?:/i.test(target)) {
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer');
    }
  }
  return doc.body.innerHTML;
}

/** `[label](address)` in a fact of a hero (the same pattern as `formatInline`). */
const INLINE_LINK = /\[([^\]]+)\]\(([^)\s]+)\)/g;

/**
 * The addresses that the hero draws as a link (`safeAppUrl`, the same rule as on the website); of any other, such as a
 * plain http one, it would show the brackets and the address.
 */
const DRAWN_LINK = /^(https:\/\/|mailto:|tel:|\/)/;

/** Until nothing changes: a link reduced to its label can leave a new link around it. */
function rewriteInline(text: string, ctx: GuestLinkContext): string {
  let before: string;
  let after = text;
  do {
    before = after;
    after = before.replace(INLINE_LINK, (_link, label: string, address: string) => {
      const target = guestLinkTarget(address, ctx);
      return target !== undefined && DRAWN_LINK.test(target) ? `[${label}](${target})` : label;
    });
  } while (after !== before);
  return after;
}

/** The fields of a section with html; `…I18n` hold one text per language. */
const HTML_FIELDS = new Set(['htmlContent', 'html', 'htmlI18n', 'contentI18n']);

type Rewrite = (text: string) => string;

/** A copy of `value` with its links rewritten; undefined = a button that leads nowhere. `rewrite` applies to the texts below. */
function guestLinksIn(value: unknown, ctx: GuestLinkContext, rewrite?: Rewrite): unknown {
  if (typeof value === 'string') return rewrite ? rewrite(value) : value;
  if (Array.isArray(value)) return value.map((item) => guestLinksIn(item, ctx, rewrite)).filter((item) => item !== undefined);
  if (typeof value !== 'object' || value === null) return value;
  const copy: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    if (key === 'actionUrl') copy[key] = guestLinkTarget(field, ctx) ?? '';
    else if (key === 'cta') { const cta = guestButton(field, ctx); if (cta) copy[key] = cta; }
    else if (key === 'ctas') copy[key] = Array.isArray(field) ? field.flatMap((cta) => guestButton(cta, ctx) ?? []) : [];
    else if (key === 'facts') copy[key] = guestFacts(field, ctx);
    else copy[key] = guestLinksIn(field, ctx, HTML_FIELDS.has(key) ? (html) => rewriteGuestHtml(html, ctx) : rewrite);
  }
  return copy['type'] === 'button' && copy['cta'] === undefined ? undefined : copy;
}

function guestButton(cta: unknown, ctx: GuestLinkContext): object | undefined {
  if (typeof cta !== 'object' || cta === null) return undefined;
  const url = guestLinkTarget((cta as { url: string }).url, ctx);
  return url === undefined ? undefined : { ...cta, url };
}

function guestFacts(facts: unknown, ctx: GuestLinkContext): unknown {
  if (!Array.isArray(facts)) return [];
  const inline = (text: unknown) => guestLinksIn(text, ctx, (value) => rewriteInline(value, ctx));
  return facts.map((fact: Record<string, unknown>) => ({
    ...fact, value: inline(fact['value']), ...(fact['valueI18n'] === undefined ? {} : { valueI18n: inline(fact['valueI18n']) }),
  }));
}

/** Applies both to a section: html in every language, buttons, `actionUrl` of images, facts of a hero. The section stays unchanged. */
export function guestSectionLinks<T extends object>(section: T, ctx: GuestLinkContext): T {
  return guestLinksIn(section, ctx) as T;
}

// ---------------------------------------------------------------- the way back from a footprint, a page or the album

/** Whether a query opens something above the overview: `?footprint=<key>`, `?page=<key>` or `?show=album`. */
function isGuestSubView(query: string | undefined): boolean {
  const params = new URLSearchParams(query);
  return !!params.get('footprint') || !!params.get('page') || params.get('show') === 'album';
}

/**
 * How many steps back in the browser's history the overview lies once the guest view has moved from one address to another;
 * undefined = unknown (a page or the album called directly, a move from elsewhere) or not needed (the overview). `fromDepth` = the same
 * for the address before. Addresses as the router writes them.
 */
export function guestPageDepth(from: string, fromDepth: number | undefined, to: string): number | undefined {
  const [fromPath, fromQuery] = from.split('?');
  const [toPath, toQuery] = to.split('?');
  if (fromPath !== toPath || !toPath.startsWith('/g/') || !isGuestSubView(toQuery)) return undefined;
  if (!isGuestSubView(fromQuery)) return 1;
  return fromDepth === undefined ? undefined : fromDepth + 1;
}

// ---------------------------------------------------------------- why a page did not open

/** Code (without 'functions/') and message of a callable's error. */
function errorParts(error: unknown): { code: string; message: string } {
  const e = (typeof error === 'object' && error !== null ? error : {}) as { code?: unknown; message?: unknown };
  return { code: String(e.code ?? '').replace(/^functions\//, ''), message: String(e.message ?? '') };
}

/** Why a listed page did not open: the server refused it ('gone'), or anything that may work later ('failed'), offline too. */
export function guestPageError(error: unknown): 'gone' | 'failed' {
  const { code, message } = errorParts(error);
  return (code === 'permission-denied' && message === 'page') || code === 'invalid-argument' ? 'gone' : 'failed';
}

/** The guest's link itself no longer opens the journal (revoked, expired, journal gone). */
export function guestLinkRefused(error: unknown): boolean {
  const { code, message } = errorParts(error);
  return code === 'not-found' || (code === 'permission-denied' && message.startsWith('link-'));
}
