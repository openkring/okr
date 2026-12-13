import type { WebsiteReviewRow } from '@okr/cms-website-render';

/**
 * Header map keys: the column keys below plus `yes`, `no`, `unknown` for the cell values. Missing keys fall back to the key itself.
 */
export const REVIEW_CSV_COLUMNS = [
  'siteId', 'name', 'tenant', 'url', 'archived', 'lastPublishedAt', 'lastPublishedBy', 'draftChangedAt',
  'impressum', 'privacy', 'terms', 'styleguide', 'cookieBanner',
] as const;

const BOM = '﻿';

/** Quote a field; the leading-character guard is deliberate (OWASP CSV injection); a leading = + - @ is prefixed with ' so a spreadsheet does not run it as a formula. */
function field(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** Excel-friendly CSV (spec 1.223): UTF-8 BOM, `;` separated, every field quoted, rows joined by CRLF. */
export function reviewRowsToCsv(rows: WebsiteReviewRow[], headers: Record<string, string>): string {
  const h = (key: string): string => headers[key] ?? key;
  const bool = (v: boolean): string => (v ? h('yes') : h('no'));
  const probe = (v: string | null | 'unknown', archived = false): string => (archived ? '–' : v === 'unknown' ? h('unknown') : v ? h('yes') : h('no'));

  const lines = [REVIEW_CSV_COLUMNS.map((c) => field(h(c))).join(';')];
  for (const r of rows) {
    lines.push([
      r.siteId, r.name, r.tenantId, r.url ?? '', bool(r.isArchived),
      r.lastPublishedAt ?? '', r.lastPublishedBy ?? '', r.draftChangedAt ?? '',
      probe(r.pages.impressum, r.isArchived), probe(r.pages.privacy, r.isArchived),
      r.pages.terms === null ? '–' : probe(r.pages.terms, r.isArchived), probe(r.pages.styleguide, r.isArchived),
      bool(r.cookieBannerEnabled),
    ].map(field).join(';'));
  }
  return BOM + lines.join('\r\n');
}
