import type { PageModel } from '@okr/shared-models';
import { fill } from '@okr/shared-util-core';

/** how many page names the warning lists before «und {n} weiteren» */
const MAX_NAMES = 3;

/**
 * The keys under which pages may list a section: the key itself, and — when it contains the tenant id — the
 * `@TID@` form that catalogue pages carry (e.g. `news_scs` is also listed as `news_@TID@`).
 */
export function sectionKeyForms(key: string, tenantId: string): string[] {
  if (!tenantId || !key.includes(tenantId)) return [key];
  return [key, key.split(tenantId).join('@TID@')];
}

/**
 * Names of the other pages that show a section. `pages` are the pages found for the section's keys. Without
 * `fromPageKey` (opened outside a page) the section is only «linked» when at least two pages show it.
 */
export function linkedPageNames(pages: PageModel[], fromPageKey: string | undefined, tenantId: string): string[] {
  const own = pages.filter((p) => !p.isArchived && (p.tenants ?? []).includes(tenantId));
  if (!fromPageKey && own.length < 2) return [];
  const names = own.filter((p) => p.okey !== fromPageKey).map((p) => p.name || p.title || p.okey);
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}

/** The warning text; '' for no names. `template` holds `{pages}`, `moreTemplate` holds `{n}`. */
export function linkedNoteText(names: string[], template: string, moreTemplate: string): string {
  if (names.length === 0) return '';
  const shown = names.slice(0, MAX_NAMES).join(', ');
  const rest = names.length - MAX_NAMES;
  const pages = rest > 0 ? `${shown} ${fill(moreTemplate, { n: rest })}` : shown;
  return fill(template, { pages });
}
