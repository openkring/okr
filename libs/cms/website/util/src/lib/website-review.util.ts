import type { BrokenLink, WebsiteReviewRow } from '@okr/cms-website-render';
import { fill } from '@okr/shared-util-core';

import type { WebsiteReviewI18n } from './website-i18n';

import type { WebsiteReviewEditFormModel } from './website-review.validations';

/** The fields `updateWebsiteOperator` accepts (mirrors `WebsiteOperatorPatch` of the data-access lib). */
export interface WebsiteReviewPatch { name?: string; languages?: string[]; tagline?: string; taglineI18n?: Record<string, string> }

const sameList = (a: string[] = [], b: string[] = []): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

/** The patch for `updateWebsiteOperator`: only the fields that changed, trimmed. Empty = nothing to save. */
export function reviewEditPatch(before: WebsiteReviewEditFormModel, after: WebsiteReviewEditFormModel): WebsiteReviewPatch {
  const patch: WebsiteReviewPatch = {};
  const name = after.name.trim();
  if (name !== before.name) patch.name = name;
  if (!sameList(before.languages, after.languages)) patch.languages = [...after.languages];
  const tagline = after.tagline.trim();
  if (tagline !== before.tagline) patch.tagline = tagline;
  // only the further languages the site offers are edited: a tagline typed before unticking a new language is dropped,
  // and a stored translation of a language not offered stays as it is (the map is sent whole, so it is merged here)
  const offered = after.languages.filter((k) => k !== 'de');
  const stored = before.taglineI18n ?? {};
  const edited = Object.fromEntries(offered.map((k) => [k, (after.taglineI18n?.[k] ?? '').trim()]));
  if (offered.some((k) => (stored[k] ?? '') !== edited[k])) {
    const merged = { ...stored, ...edited };
    // an emptied offered translation is removed rather than stored as ''
    patch.taglineI18n = Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== ''));
  }
  return patch;
}

/** Visible rows: archived ones only on request; the filter matches name, tenant or site id. */
export function filterReviewRows(rows: WebsiteReviewRow[], filter: string, showArchived: boolean): WebsiteReviewRow[] {
  const term = filter.trim().toLowerCase();
  return rows.filter((r) => (showArchived || !r.isArchived) &&
    (!term || r.name.toLowerCase().includes(term) || r.tenantId.toLowerCase().includes(term) || r.siteId.toLowerCase().includes(term)));
}

/** A draft saved after the last publication: the row shows a dot. */
export function hasUnpublishedChanges(row: Pick<WebsiteReviewRow, 'draftChangedAt' | 'lastPublishedAt'>): boolean {
  return !!row.draftChangedAt && !!row.lastPublishedAt && row.draftChangedAt > row.lastPublishedAt;
}

/** The error codes of `checkWebsiteLinks`; each has a `review.links.error.<code>` key. */
const LINK_ERROR_KEYS: Record<string, keyof WebsiteReviewI18n> = {
  timeout: 'links_error_timeout',
  dnsError: 'links_error_dns',
  connectionFailed: 'links_error_connection',
  tooManyRedirects: 'links_error_redirects',
  blockedTarget: 'links_error_blocked',
  fetchFailed: 'links_error_fetch',
};

/** What is wrong with one link: «nicht prüfbar», its HTTP status, a known error in words, else the raw code. */
export function brokenLinkReason(link: BrokenLink, i18n: WebsiteReviewI18n): string {
  if (link.uncheckable) return i18n.links_uncheckable();
  if (link.status !== undefined) return fill(i18n.links_status(), { status: link.status });
  const key = link.error ? LINK_ERROR_KEYS[link.error] : undefined;
  return key ? i18n[key]() : (link.error ?? '');
}
