export type SitemapTarget = 'app' | 'web';

/** 'nav' = the editable navigation tree; the others are MenuGraph levels (GraphLevel). */
export type SitemapLevel = 'nav' | 'all' | 1 | 2 | 3;

/** The level button's cycle. */
export const SITEMAP_LEVELS: readonly SitemapLevel[] = ['nav', 1, 2, 3, 'all'];

/** The website tab only exists when the tenant has a website; anything else falls back to the app. */
export function resolveSitemapTarget(target: string | undefined, hasWebsite: boolean): SitemapTarget {
  return target === 'web' && hasWebsite ? 'web' : 'app';
}
