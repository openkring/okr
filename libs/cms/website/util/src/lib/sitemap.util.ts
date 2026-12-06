export type SitemapTarget = 'app' | 'web';

/** The website tab only exists when the tenant has a website; anything else falls back to the app. */
export function resolveSitemapTarget(target: string | undefined, hasWebsite: boolean): SitemapTarget {
  return target === 'web' && hasWebsite ? 'web' : 'app';
}
