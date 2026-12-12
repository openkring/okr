import { SECTION_FACTS_MAX, SectionFact } from '@okr/shared-models';
import { formatInline } from '@okr/shared-util-core';

/**
 * A link target the app may put into formatted tile text (spec 1.214 §5.5). Same rules as the website's
 * `safeSiteUrl` (cms-website-render, section-mapper.ts) — https:, mailto:, tel:, `#anchor`, `/path` and a
 * relative `page.html`; everything else (javascript:, data:, plain http:, `//host`, backslashes) is
 * rejected. Kept as a twin because the app must not import cms-website-render. Returns the trimmed url,
 * or '' when unsafe.
 */
export function safeAppUrl(url: string): string {
  if (typeof url !== 'string') return '';
  const u = url.trim();
  if (u.length === 0) return '';
  // eslint-disable-next-line no-control-regex -- rejecting control characters is the point
  if (/[\\\u0000-\u001f\u007f]/.test(u)) return '';
  let ok: boolean;
  if (u.startsWith('https://') || u.startsWith('mailto:') || u.startsWith('tel:')) ok = true;
  else if (u.startsWith('#')) ok = u.length > 1;
  else if (u.startsWith('/')) ok = /^\/(?![/\\])/.test(u);
  else ok = /^[\w-]+\.html([?#].*)?$/.test(u);
  return ok ? u : '';
}

/** Tile text or a fact value in the inline format as HTML for `[innerHTML]`; '' for empty text. */
export function formatAppInline(text: string | undefined): string {
  return typeof text === 'string' && text.trim() ? formatInline(text, safeAppUrl) : '';
}

/** `[label](url)` of the inline format (same pattern as formatInline) */
const INLINE_LINK = /\[([^\]]+)\]\(([^)\s]+)\)/g;

/**
 * Tile text in the inline format as HTML without any link: each `[label](url)` keeps only its label as text.
 * For a tile that is itself a link (drawn as a button in the app): a link inside a link is not allowed —
 * the website's tile.hbs shows the plain text of such a tile for the same reason.
 */
export function formatAppInlineNoLinks(text: string | undefined): string {
  return typeof text === 'string' && text.trim() ? formatInline(text.replace(INLINE_LINK, '$1'), () => '') : '';
}

/** A fact as the app draws it: its value already formatted. */
export interface AppFact {
  label: string;
  valueHtml: string;
  emphasis: boolean;
}

/** Facts that can be drawn (label and value set), at most SECTION_FACTS_MAX, values formatted. */
export function appFacts(facts: SectionFact[] | undefined): AppFact[] {
  const out: AppFact[] = [];
  for (const f of facts ?? []) {
    const label = typeof f?.label === 'string' ? f.label.trim() : '';
    const valueHtml = formatAppInline(f?.value);
    if (!label || !valueHtml) continue;
    out.push({ label, valueHtml, emphasis: f.emphasis === true });
    if (out.length >= SECTION_FACTS_MAX) break;
  }
  return out;
}
