// apps/functions/src/marketing/website.ts
//
// Website reading for `enrichFromWebsite` (spec 1.192 §6.3): the given page plus at most two
// same-host subpages that look like «Kontakt», «Über uns», «Verein» or «Impressum».
//
// Every fetch goes through the NewsCenter relay's guarded `relayFetch` (SSRF: public http(s) only,
// resolved addresses checked on every connection and redirect hop), 5 s timeout, html only, the body
// cut at 1 MB. `robots.txt` is honoured. The page TEXT (never the html) is cached for 7 days in the
// gateway cache, scope `tenant`, keyed by the normalised URL.

import { HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';

import { gatewayFetch } from '../_gateway/http';
import { readCache, writeCache, isExpired } from '../_gateway/cache';
import { cacheKey } from '../_gateway/cache-key';
import type { GatewayContext } from '../_gateway/provider';
import { contentTypeOf, relayFetch, NEWS_RELAY_MAX_BYTES } from '../_gateway/adapters/news-feed';
import { decodeEntities, htmlToText } from '../email/html-to-text';
import { siteFacts, type SiteFacts } from '../web-extract/rule-answer.util';
import { toPageContent } from '../web-extract/page-content.util';
import type { WebsitePage } from './prompts';

export const WEB_TIMEOUT_MS = 5000;
/** Per-page cap (1 MB); a longer body is cut, not refused. */
export const WEB_PAGE_MAX_BYTES = 1024 * 1024;
/** Text kept per page — bounds the prompt and keeps the cache doc under Firestore's 1 MiB. */
export const WEB_TEXT_MAX = 15_000;
export const WEB_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const WEB_CACHE_PROVIDER = 'marketing-agent';
export const WEB_MAX_SUBPAGES = 2;
const SUBPAGE_PATH = /(kontakt|contact|ueber|uber|about|verein|impressum)/i;
const USER_AGENT = 'openkring-marketing-agent/1.0';
/** Product token matched against `User-agent:` lines in robots.txt. */
const ROBOTS_TOKEN = 'openkring';
export const READ_ERROR = 'Die Website konnte nicht gelesen werden.';
export const TOO_LARGE_ERROR = 'Die Seite ist zu gross, um gelesen zu werden.';

export interface WebsiteDeps {
  fetch: typeof gatewayFetch;
  /** DNS seam for tests: host → all its addresses. Default: the system resolver. */
  lookup?: (host: string) => Promise<string[]>;
  readCache: typeof readCache;
  writeCache: typeof writeCache;
  now: () => number;
}

export const realWebsiteDeps: WebsiteDeps = { fetch: gatewayFetch, readCache, writeCache, now: () => Date.now() };

/** `verein.ch/Kontakt/#x` → `https://verein.ch/Kontakt`: scheme added, host lowercased, hash and trailing slash dropped. */
export function normaliseUrl(raw: string): string {
  let s = String(raw ?? '').trim();
  if (!s) throw new HttpsError('invalid-argument', 'Bitte gib eine Website-Adresse an.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    throw new HttpsError('invalid-argument', 'Die Website-Adresse ist ungültig.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new HttpsError('invalid-argument', 'Die Website-Adresse ist ungültig.');
  }
  url.hash = '';
  let out = url.toString();
  if (url.pathname !== '/' && !url.search && out.endsWith('/')) out = out.slice(0, -1);
  return out;
}

function stripWww(host: string): string {
  return host.toLowerCase().replace(/^www\./, '');
}

/** At most two same-host links of `html` whose path looks like a contact/about/imprint page. */
export function pickSubpages(html: string, baseUrl: string): string[] {
  const base = new URL(baseUrl);
  base.hash = '';
  const host = stripWww(base.hostname);
  const out: string[] = [];
  const anchors = /<a\b[^>]*?\bhref\s*=\s*(["'])(.*?)\1/gi;
  for (const m of html.matchAll(anchors)) {
    let url: URL;
    try {
      url = new URL(decodeEntities(m[2]).trim(), base);
    } catch {
      continue;
    }
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || stripWww(url.hostname) !== host) continue;
    url.hash = '';
    let path: string;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      path = url.pathname;
    }
    if (!SUBPAGE_PATH.test(path.toLowerCase().replace(/ü/g, 'ue'))) continue;
    const href = url.toString();
    if (href === base.toString() || out.includes(href)) continue;
    out.push(href);
    if (out.length === WEB_MAX_SUBPAGES) break;
  }
  return out;
}

function patternToRegExp(pattern: string): RegExp {
  const anchored = pattern.endsWith('$');
  const body = (anchored ? pattern.slice(0, -1) : pattern)
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${body}${anchored ? '$' : ''}`);
}

/**
 * robots.txt check for `path` (path + query): the group naming `openkring`, else the `*` group;
 * the longest matching rule wins, a tie goes to Allow. No file or no matching group → allowed.
 */
export function isAllowedByRobots(robotsTxt: string, path: string, agent = ROBOTS_TOKEN): boolean {
  type Group = { agents: string[]; rules: { allow: boolean; pattern: string }[] };
  const groups: Group[] = [];
  let current: Group | undefined;
  for (const rawLine of (robotsTxt ?? '').split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const field = m[1].toLowerCase();
    const value = m[2].trim();
    if (field === 'user-agent') {
      if (!current || current.rules.length > 0) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
    } else if ((field === 'allow' || field === 'disallow') && current) {
      if (value) current.rules.push({ allow: field === 'allow', pattern: value });
    }
  }
  const token = agent.toLowerCase();
  const own = groups.filter((g) => g.agents.some((a) => a !== '*' && token.startsWith(a)));
  const chosen = own.length > 0 ? own : groups.filter((g) => g.agents.includes('*'));
  let best: { allow: boolean; length: number } | undefined;
  for (const rule of chosen.flatMap((g) => g.rules)) {
    if (!patternToRegExp(rule.pattern).test(path)) continue;
    const length = rule.pattern.length;
    if (!best || length > best.length || (length === best.length && rule.allow)) best = { allow: rule.allow, length };
  }
  return best ? best.allow : true;
}

/** True when `err` or one of its causes is axios aborting on `maxContentLength`. */
function isTooLarge(err: unknown): boolean {
  let cur: unknown = err;
  for (let i = 0; i < 4 && cur; i++) {
    if (/maxContentLength/i.test(String((cur as { message?: unknown }).message ?? ''))) return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

function readError(err: unknown): HttpsError {
  const reason = (err as HttpsError | undefined)?.details as { reason?: string } | undefined;
  if (err instanceof HttpsError && reason?.reason === 'blocked') {
    return new HttpsError('failed-precondition', READ_ERROR, { reason: 'blocked' });
  }
  if (isTooLarge(err)) return new HttpsError('failed-precondition', TOO_LARGE_ERROR, { reason: 'too-large' });
  return new HttpsError('unavailable', READ_ERROR, { reason: 'unreachable' });
}

export interface FetchedPage {
  html: string;
  /** The URL actually served, after redirects. */
  finalUrl: string;
}

/** The html of one page under the guards (a body over 1 MB is cut) and the URL served after redirects. */
export async function fetchPage(url: string, deps: Pick<WebsiteDeps, 'fetch' | 'lookup'>): Promise<FetchedPage> {
  let res: Awaited<ReturnType<typeof relayFetch>>;
  try {
    res = await relayFetch(url, {
      responseType: 'text',
      accept: 'text/html, application/xhtml+xml;q=0.9',
      // transport cap above the page cap, so an oversized page is cut below rather than refused
      maxBytes: NEWS_RELAY_MAX_BYTES,
      timeoutMs: WEB_TIMEOUT_MS,
      userAgent: USER_AGENT,
      allowHttp: true,
      deps,
    });
  } catch (err) {
    throw readError(err);
  }
  if (!/html/i.test(contentTypeOf(res.headers))) {
    throw new HttpsError('failed-precondition', READ_ERROR, { reason: 'content-type' });
  }
  const body = typeof res.data === 'string' ? res.data : String(res.data ?? '');
  return { html: body.length > WEB_PAGE_MAX_BYTES ? body.slice(0, WEB_PAGE_MAX_BYTES) : body, finalUrl: res.finalUrl || url };
}

/** The site's robots.txt, or '' when there is none or it cannot be read (= everything allowed). */
async function fetchRobots(origin: string, deps: Pick<WebsiteDeps, 'fetch' | 'lookup'>): Promise<string> {
  try {
    const res = await relayFetch(`${origin}/robots.txt`, {
      responseType: 'text', accept: 'text/plain', maxBytes: 512 * 1024, timeoutMs: WEB_TIMEOUT_MS, userAgent: USER_AGENT, allowHttp: true, deps,
    });
    return typeof res.data === 'string' && !/html/i.test(contentTypeOf(res.headers)) ? res.data : '';
  } catch {
    return '';
  }
}

function pathOf(url: string): string {
  const u = new URL(url);
  return `${u.pathname}${u.search}`;
}

function pageText(html: string): string {
  const text = htmlToText(html);
  return text.length > WEB_TEXT_MAX ? text.slice(0, WEB_TEXT_MAX) : text;
}

interface HtmlPage {
  url: string;
  html: string;
}

/**
 * The html of the page and up to two subpages, under every guard: robots.txt, the SSRF-safe fetch, the size cap. `url` is the
 * normalised address. Both readers below share it, so they fail with the same reasons.
 */
async function fetchSite(url: string, deps: WebsiteDeps): Promise<HtmlPage[]> {
  const robots = await fetchRobots(new URL(url).origin, deps);
  if (!isAllowedByRobots(robots, pathOf(url))) {
    throw new HttpsError('failed-precondition', READ_ERROR, { reason: 'robots' });
  }
  const { html, finalUrl } = await fetchPage(url, deps);
  const pages: HtmlPage[] = [{ url, html }];
  // after a redirect (verein.ch → www.verein.ch, http → https) links resolve against the page served,
  // and the subpages answer to that host's robots.txt
  const servedOrigin = new URL(finalUrl).origin;
  const subRobots = servedOrigin === new URL(url).origin ? robots : await fetchRobots(servedOrigin, deps);
  for (const sub of pickSubpages(html, finalUrl)) {
    if (!isAllowedByRobots(subRobots, pathOf(sub))) continue;
    try {
      pages.push({ url: sub, html: (await fetchPage(sub, deps)).html });
    } catch {
      // a missing «Kontakt» page is no reason to fail the whole read
      logger.info('marketingAgent: subpage skipped', { host: new URL(sub).hostname });
    }
  }
  return pages;
}

/** Text of the page and up to two subpages; cached 7 days per tenant and normalised URL. */
export async function readWebsite(rawUrl: string, ctx: GatewayContext, deps: WebsiteDeps = realWebsiteDeps): Promise<WebsitePage[]> {
  const url = normaliseUrl(rawUrl);
  const key = cacheKey(WEB_CACHE_PROVIDER, 'tenant', ctx, { url });
  const nowMs = deps.now();
  const hit = await deps.readCache<WebsitePage[]>(key);
  if (hit && !isExpired(hit, nowMs) && Array.isArray(hit.raw) && hit.raw.length > 0) return hit.raw;

  const pages = (await fetchSite(url, deps)).map((page) => ({ url: page.url, text: pageText(page.html) }));
  await deps.writeCache(key, WEB_CACHE_PROVIDER, 'tenant', {
    raw: pages, sourceTimestamp: null, etag: null, storedAtMs: nowMs, expiresAtMs: nowMs + WEB_CACHE_TTL_MS,
  });
  return pages;
}

/** What the page and its subpages state about the site itself, without Gemini. Read fresh: the text cache keeps no html. */
export async function readSiteFacts(rawUrl: string, deps: WebsiteDeps = realWebsiteDeps): Promise<SiteFacts> {
  const pages = await fetchSite(normaliseUrl(rawUrl), deps);
  return siteFacts(pages.map((page) => toPageContent(page.html, page.url)));
}
