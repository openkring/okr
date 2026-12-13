// Operator-only review list of all tenant websites (spec 1.223): one row per `websites` doc with probes of the live site.
import { onCall, type CallableRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { AppConfigCollection, WebsiteCollection, type WebsiteModel } from '@okr/shared-models';
import { findReviewPages, type ReviewPageKind, type WebsiteReviewRow } from '@okr/cms-website-render';
import { assertOperator } from './operator';

const REGION = 'europe-west6';
const PROBE_TIMEOUT_MS = 10_000;
const STYLEGUIDE_PATHS = ['/brand-styleguide', '/assets/brand-styleguide.html', '/styleguide'];
const PROBED_KINDS = ['impressum', 'privacy', 'terms'] as const;

export type FetchLike = (
  url: string,
  init?: { method?: string; redirect?: 'manual' | 'follow'; signal?: AbortSignal },
) => Promise<{ status: number; headers: { get(n: string): string | null }; text(): Promise<string> }>;

export interface ReviewDeps {
  sites: WebsiteModel[];
  cookieBanner: (tenantId: string) => Promise<boolean>;
  fetch: FetchLike;
  timeoutMs: number;
}

type PageResult = string | null | 'unknown';

/** The public URL of a site: its domain, else the Hosting default host, else none. */
function siteUrl(site: WebsiteModel): string | null {
  const domain = (site.domain ?? '').trim();
  if (domain !== '') return /^https?:\/\//i.test(domain) ? domain : `https://${domain}`;
  const hostingSite = (site.hostingSite ?? '').trim();
  return hostingSite !== '' ? `https://${hostingSite}.web.app` : null;
}

/** A URL counts only if it answers 200: HEAD, falling back to GET when HEAD is not allowed (405). */
async function answers200(deps: ReviewDeps, url: string): Promise<boolean> {
  const probe = async (method: string) => {
    const res = await deps.fetch(url, { method, redirect: 'follow', signal: AbortSignal.timeout(deps.timeoutMs) });
    return res.status;
  };
  let status = await probe('HEAD');
  if (status === 405) status = await probe('GET');
  return status === 200;
}

async function probePage(deps: ReviewDeps, url: string | null): Promise<PageResult> {
  if (url === null) return null;
  try {
    return (await answers200(deps, url)) ? url : null;
  } catch {
    return 'unknown';
  }
}

async function probeStyleguide(deps: ReviewDeps, origin: string): Promise<PageResult> {
  let failed = false;
  for (const path of STYLEGUIDE_PATHS) {
    const url = new URL(path, origin).href;
    try {
      if (await answers200(deps, url)) return url;
    } catch {
      failed = true;
    }
  }
  return failed ? 'unknown' : null;
}

async function probeSite(deps: ReviewDeps, url: string): Promise<Record<ReviewPageKind, PageResult>> {
  const unknown: Record<ReviewPageKind, PageResult> = { impressum: 'unknown', privacy: 'unknown', terms: 'unknown', styleguide: 'unknown' };
  let html: string;
  try {
    const res = await deps.fetch(url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(deps.timeoutMs) });
    if (res.status !== 200) return unknown;
    html = await res.text();
  } catch {
    return unknown;
  }
  const found = findReviewPages(html, url);
  const [impressum, privacy, terms, styleguide] = await Promise.all([
    ...PROBED_KINDS.map((kind) => probePage(deps, found[kind])),
    probeStyleguide(deps, url),
  ]);
  return { impressum, privacy, terms, styleguide };
}

async function buildRow(deps: ReviewDeps, site: WebsiteModel): Promise<WebsiteReviewRow> {
  const tenantId = site.tenants?.[0] ?? '';
  const url = siteUrl(site);
  const isArchived = site.isArchived === true;
  const cookieBannerEnabled = tenantId === '' ? false : await deps.cookieBanner(tenantId).catch(() => false);
  const probed = !isArchived && url !== null;
  const pages = probed
    ? await probeSite(deps, url)
    : ({ impressum: null, privacy: null, terms: null, styleguide: null } as Record<ReviewPageKind, PageResult>);
  const row: WebsiteReviewRow = { siteId: site.okey, name: site.name ?? '', tenantId, url, isArchived, pages, cookieBannerEnabled };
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

export const listWebsiteReview = onCall(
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
    const rows = await buildReviewRows({ sites, cookieBanner, fetch: fetch as unknown as FetchLike, timeoutMs: PROBE_TIMEOUT_MS });
    logger.info(`${CF_NAME}: ${rows.length} sites`);
    return { rows };
  },
);
