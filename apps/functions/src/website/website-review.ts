// Operator-only review list of all tenant websites (spec 1.223): one row per `websites` doc with probes of the live site.
import { type CallableRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { AppConfigCollection, WebsiteCollection, type WebsiteModel } from '@okr/shared-models';
import { findReviewPages, type ReviewPageKind, type WebsiteReviewRow } from '@okr/cms-website-render';
import { assertOperator } from './operator';
import { guardedFetch, type FetchLike } from './guarded-fetch';

import { onSecureCall } from '../_shared/secure-call';
export type { FetchLike };

const REGION = 'europe-west6';
const PROBE_TIMEOUT_MS = 10_000;
const STYLEGUIDE_PATHS = ['/brand-styleguide', '/assets/brand-styleguide.html', '/styleguide'];
const PROBED_KINDS = ['impressum', 'privacy', 'terms'] as const;

export interface ReviewDeps {
  sites: WebsiteModel[];
  cookieBanner: (tenantId: string) => Promise<boolean>;
  /** Test seam only; leave unset in production so guardedFetch uses its guarded node:http fetch. */
  fetch?: FetchLike;
  timeoutMs: number;
  /** DNS lookup used by the SSRF guard; injectable for tests. */
  lookup?: (host: string) => Promise<string[]>;
}

type PageResult = string | null | 'unknown';

/** The public URL of a site: its domain, else the Hosting default host, else none. */
export function siteUrl(site: WebsiteModel): string | null {
  const domain = (site.domain ?? '').trim();
  if (domain !== '') return /^https?:\/\//i.test(domain) ? domain : `https://${domain}`;
  const hostingSite = (site.hostingSite ?? '').trim();
  return hostingSite !== '' ? `https://${hostingSite}.web.app` : null;
}

/** A URL counts only if it answers 200 on the site's own host: HEAD, falling back to GET when HEAD is not allowed (405). */
async function answers200(deps: ReviewDeps, url: string, host: string): Promise<boolean> {
  const opts = { sameHostAs: host, lookup: deps.lookup, fetchImpl: deps.fetch };
  let { status } = await guardedFetch(url, { method: 'HEAD', timeoutMs: deps.timeoutMs }, opts);
  if (status === 405) ({ status } = await guardedFetch(url, { method: 'GET', timeoutMs: deps.timeoutMs }, opts));
  return status === 200;
}

async function probePage(deps: ReviewDeps, url: string | null, host: string): Promise<PageResult> {
  if (url === null) return null;
  try {
    return (await answers200(deps, url, host)) ? url : null;
  } catch {
    return 'unknown';
  }
}

async function probeStyleguide(deps: ReviewDeps, origin: string, host: string): Promise<PageResult> {
  let failed = false;
  for (const path of STYLEGUIDE_PATHS) {
    try {
      const url = new URL(path, origin).href;
      if (await answers200(deps, url, host)) return url;
    } catch {
      failed = true;
    }
  }
  return failed ? 'unknown' : null;
}

const ALL_UNKNOWN = (): Record<ReviewPageKind, PageResult> => ({ impressum: 'unknown', privacy: 'unknown', terms: 'unknown', styleguide: 'unknown' });

async function probeSite(deps: ReviewDeps, url: string): Promise<Record<ReviewPageKind, PageResult>> {
  let html: string;
  let pageUrl = url;
  const host = new URL(url).host;
  try {
    const res = await guardedFetch(url, { method: 'GET', timeoutMs: deps.timeoutMs }, { sameHostAs: host, lookup: deps.lookup, fetchImpl: deps.fetch, wantBody: true });
    if (res.status !== 200 || res.body === undefined) return ALL_UNKNOWN();
    html = res.body;
    pageUrl = res.finalUrl || url;
  } catch {
    return ALL_UNKNOWN();
  }
  const found = findReviewPages(html, pageUrl);
  const [impressum, privacy, terms, styleguide] = await Promise.all([
    ...PROBED_KINDS.map((kind) => probePage(deps, found[kind], host)),
    probeStyleguide(deps, url, host),
  ]);
  return { impressum, privacy, terms, styleguide };
}

async function buildRow(deps: ReviewDeps, site: WebsiteModel): Promise<WebsiteReviewRow> {
  const tenantId = site.tenants?.[0] ?? '';
  const url = siteUrl(site);
  const isArchived = site.isArchived === true;
  const cookieBannerEnabled = tenantId === '' ? false : await deps.cookieBanner(tenantId).catch(() => false);
  let pages: Record<ReviewPageKind, PageResult>;
  if (isArchived) pages = { impressum: null, privacy: null, terms: null, styleguide: null };
  else if (url === null) pages = ALL_UNKNOWN();
  else {
    try {
      pages = await probeSite(deps, url);
    } catch {
      pages = ALL_UNKNOWN(); // one broken site must not fail the list for every tenant
    }
  }
  const row: WebsiteReviewRow = {
    siteId: site.okey, name: site.name ?? '', tenantId, url, isArchived, pages, cookieBannerEnabled,
    languages: site.languages ?? [], tagline: site.tagline ?? '',
  };
  if (site.taglineI18n) row.taglineI18n = { ...site.taglineI18n } as Record<string, string>;
  if (site.lastPublishedAt) row.lastPublishedAt = site.lastPublishedAt;
  if (site.lastPublishedBy) row.lastPublishedBy = site.lastPublishedBy;
  if (site.draftChangedAt) row.draftChangedAt = site.draftChangedAt;
  if (site.templateVersion) row.templateVersion = site.templateVersion;
  return row;
}

/** One row per site, sorted by name; sites are probed in parallel, archived sites are not probed. */
export async function buildReviewRows(deps: ReviewDeps): Promise<WebsiteReviewRow[]> {
  const rows = await Promise.all(deps.sites.map((site) => buildRow(deps, site)));
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

/** The production deps: no `fetch` on purpose, the global one would bypass the address guard. */
export function productionReviewDeps(sites: WebsiteModel[], cookieBanner: (tenantId: string) => Promise<boolean>): ReviewDeps {
  return { sites, cookieBanner, timeoutMs: PROBE_TIMEOUT_MS };
}

export const listWebsiteReview = onSecureCall('listWebsiteReview',
  { region: REGION, enforceAppCheck: true, cors: true, memory: '1GiB', timeoutSeconds: 300 },
  async (request: CallableRequest): Promise<{ rows: WebsiteReviewRow[] }> => {
    const CF_NAME = 'listWebsiteReview';
    const db = getFirestore();
    await assertOperator(db, request, CF_NAME);
    const snap = await db.collection(WebsiteCollection).get();
    const sites = snap.docs.map((d) => ({ ...d.data(), okey: d.id }) as unknown as WebsiteModel);
    const banners = new Map<string, Promise<boolean>>();
    const cookieBanner = (tenantId: string): Promise<boolean> => {
      let cached = banners.get(tenantId);
      if (!cached) {
        cached = db.collection(AppConfigCollection).doc(tenantId).get().then((s) => s.data()?.['cookieBannerEnabled'] === true);
        banners.set(tenantId, cached);
      }
      return cached;
    };
    const rows = await buildReviewRows(productionReviewDeps(sites, cookieBanner));
    logger.info(`${CF_NAME}: ${rows.length} sites`);
    return { rows };
  },
);
