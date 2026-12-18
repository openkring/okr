// checkWebsiteLinks (spec 1.223): crawl one site's same-host pages and test every distinct link once.
// Every request goes through guardedFetch (SSRF guard); the global fetch is never used.
import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { WebsiteCollection, type WebsiteModel } from '@okr/shared-models';
import { extractLinks, type BrokenLink, type LinkCheckResult } from '@okr/cms-website-render';
import { assertOperator } from './operator';
import { guardedFetch, type FetchLike } from './guarded-fetch';
import { siteUrl } from './website-review';
import { SAFE_SITE_ID } from './publish-website';

import { onSecureCall } from '../_shared/secure-call';
const REGION = 'europe-west6';

export interface CrawlCaps {
  maxPages: number;
  concurrency: number;
  perUrlMs: number;
  totalMs: number;
}

export interface CrawlSeams {
  fetchImpl?: FetchLike;
  lookup?: (host: string) => Promise<string[]>;
}

export const DEFAULT_CAPS: CrawlCaps = { maxPages: 200, concurrency: 8, perUrlMs: 10_000, totalMs: 120_000 };

/** Outside sites that refuse bots answer these; they say nothing about whether the link works. */
const UNCHECKABLE_STATUS = new Set([401, 403, 429]);

/** Runs `worker` over `items` with at most `limit` in flight. */
async function pool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const run = async (): Promise<void> => {
    while (next < items.length) await worker(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
}

/** A small stable set of codes; never free text. */
function errorName(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e);
  const code = String((e as { code?: unknown } | null)?.code ?? '');
  const text = `${code} ${message}`;
  if (message === 'too-many-redirects') return 'tooManyRedirects';
  if (message === 'blocked-target') return 'blockedTarget';
  if (e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')) return 'timeout';
  if (/ENOTFOUND|EAI_AGAIN/.test(text)) return 'dnsError';
  if (/ECONNREFUSED|ECONNRESET|EPIPE|socket/i.test(text)) return 'connectionFailed';
  return 'fetchFailed';
}

const bareHost = (h: string): string => h.toLowerCase().replace(/^www\./, '');
const HAS_FILE_EXTENSION = /\.[a-z0-9]{2,5}$/i;

export async function crawlAndCheck(startUrl: string, caps: CrawlCaps, seams: CrawlSeams = {}): Promise<Omit<LinkCheckResult, 'siteId'>> {
  const host = new URL(startUrl).host;
  const deadline = Date.now() + caps.totalMs;
  const crawlSignal = AbortSignal.timeout(caps.totalMs);
  const base = { lookup: seams.lookup, fetchImpl: seams.fetchImpl };
  const init = (method: 'HEAD' | 'GET') => ({ method, timeoutMs: caps.perUrlMs, signal: crawlSignal });
  /** The crawl-wide cap ended this item: not a broken link, the result is just incomplete. */
  const cutOff = (): boolean => {
    if (crawlSignal.aborted) truncated = true;
    return crawlSignal.aborted;
  };
  let truncated = false;
  let pagesCrawled = 0;
  let urlsChecked = 0;
  const broken = new Map<string, BrokenLink>();
  const assets = new Map<string, Set<string>>();
  const external = new Map<string, Set<string>>();

  const addTo = (map: Map<string, Set<string>>, url: string, from: string): void => {
    let set = map.get(url);
    if (!set) map.set(url, (set = new Set()));
    set.add(from);
  };
  const markBroken = (url: string, foundOn: Iterable<string>, detail: { status?: number; error?: string; uncheckable?: boolean }): void => {
    broken.set(url, { url, foundOn: [...foundOn], ...detail });
  };

  // 1. BFS over same-host pages.
  const start = new URL(startUrl).href;
  const seen = new Set<string>([start]);
  const referrers = new Map<string, Set<string>>([[start, new Set()]]);
  let level = [start];
  while (level.length > 0 && !truncated) {
    const nextLevel: string[] = [];
    await pool(level, caps.concurrency, async (url) => {
      if (truncated) return;
      if (Date.now() >= deadline || pagesCrawled >= caps.maxPages) { truncated = true; return; }
      pagesCrawled++;
      urlsChecked++;
      try {
        const res = await guardedFetch(url, init('GET'), { ...base, sameHostAs: host, wantBody: true });
        if (res.status >= 400) return markBroken(url, referrers.get(url) ?? [], { status: res.status });
        seen.add(res.finalUrl);
        if (res.status !== 200 || res.body === undefined) return; // off-host redirect or empty: nothing to crawl
        if (res.contentType !== undefined && !/^text\/html/i.test(res.contentType)) return;
        const links = extractLinks(res.body, res.finalUrl);
        for (const a of links.assets) addTo(assets, a, url);
        for (const e of links.external) {
          // the apex / www twin of the start host is the same site
          if (bareHost(new URL(e).host) !== bareHost(host)) addTo(external, e, url);
          else if (HAS_FILE_EXTENSION.test(new URL(e).pathname)) addTo(assets, e, url);
          else links.pages.push(e);
        }
        for (const p of links.pages) {
          addTo(referrers, p, url);
          if (!seen.has(p)) { seen.add(p); nextLevel.push(p); }
        }
      } catch (e) {
        if (cutOff()) return;
        markBroken(url, referrers.get(url) ?? [], { error: errorName(e) });
      }
    });
    level = nextLevel;
  }

  // 2. Test every distinct asset and outside link once.
  const targets = [
    ...[...assets].map(([url, from]) => ({ url, from, outside: false })),
    ...[...external].map(([url, from]) => ({ url, from, outside: true })),
  ].filter((t) => !seen.has(t.url));
  await pool(targets, caps.concurrency, async ({ url, from, outside }) => {
    if (Date.now() >= deadline) { truncated = true; return; }
    urlsChecked++;
    const opts = { ...base, ...(outside ? {} : { sameHostAs: host }) };
    try {
      let res = await guardedFetch(url, init('HEAD'), opts);
      if (res.status === 405) res = await guardedFetch(url, init('GET'), opts);
      if (outside && UNCHECKABLE_STATUS.has(res.status)) return markBroken(url, from, { status: res.status, uncheckable: true });
      if (res.status >= 400) markBroken(url, from, { status: res.status });
    } catch (e) {
      if (cutOff()) return;
      const error = errorName(e);
      if (outside && error === 'blockedTarget') markBroken(url, from, { error, uncheckable: true });
      else markBroken(url, from, { error });
    }
  });

  return { pagesCrawled, urlsChecked, truncated, broken: [...broken.values()] };
}

export const checkWebsiteLinks = onSecureCall('checkWebsiteLinks',
  { region: REGION, enforceAppCheck: true, cors: true, memory: '512MiB', timeoutSeconds: 180 },
  async (request: CallableRequest<{ siteId?: string }>): Promise<LinkCheckResult> => {
    const CF_NAME = 'checkWebsiteLinks';
    const db = getFirestore();
    await assertOperator(db, request, CF_NAME);
    const siteId = request.data?.siteId;
    if (typeof siteId !== 'string' || !SAFE_SITE_ID.test(siteId)) throw new HttpsError('invalid-argument', 'siteId is missing or invalid');
    const snap = await db.collection(WebsiteCollection).doc(siteId).get();
    if (!snap.exists) throw new HttpsError('not-found', 'Website nicht gefunden.');
    const url = siteUrl({ ...snap.data(), okey: snap.id } as unknown as WebsiteModel);
    if (url === null) throw new HttpsError('failed-precondition', 'Die Website hat weder eine Domain noch eine Hosting-Site.');
    const result = await crawlAndCheck(url, DEFAULT_CAPS);
    logger.info(`${CF_NAME}: ${siteId} pages=${result.pagesCrawled} checked=${result.urlsChecked} broken=${result.broken.length}`);
    return { siteId, ...result };
  },
);
