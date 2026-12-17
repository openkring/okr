import type { ArticleSection } from './section.model';
import type { WebsiteModel } from './website.model';

/**
 * The public page of a news article. Pure; never throws on malformed stored data. Lives here, not in the cms section util, because the
 * Cloud Functions (marketing assistant) need it too and cannot import an Angular lib.
 */

type Loose = Record<string, unknown>;

function isObject(value: unknown): value is Loose {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function objectOf(value: unknown): Loose {
  return isObject(value) ? value : {};
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** The sites with a news article page. */
const NEWS_ARTICLE_SITES: readonly string[] = ['scs', 'la21staefa'];

/** The id of an article in an address: its name, else its key. The rule of publicApi (functions, routes/news.ts). */
export function articleSlug(section: Pick<ArticleSection, 'name' | 'okey'>): string {
  return str(section.name) || str(section.okey);
}

/**
 * `isPublicRole` of `@okr/cms-website-render` (publicApi serves a news article by it). Not imported: that lib brings Handlebars.
 */
export function isPublicArticleRole(roleNeeded: unknown): boolean {
  return roleNeeded === 'none' || roleNeeded === 'public';
}

/**
 * The page where everybody can read the article without login; undefined when there is none. The news API serves the published, public
 * articles of the site's tenant only: the article's `tenants` must contain the site's key, which is the tenant's.
 */
export function newsArticleUrl(site: Pick<WebsiteModel, 'okey' | 'domain'> | undefined, section: ArticleSection): string | undefined {
  const origin = str(objectOf(site)['domain']).replace(/\/+$/, '');
  const siteKey = str(objectOf(site)['okey']);
  if (!isObject(section) || !NEWS_ARTICLE_SITES.includes(siteKey) || !/^https:\/\/[^\s/?#]+$/.test(origin)) return undefined;
  const article: Loose = section;
  if (article['type'] !== 'article' || article['isArchived'] || article['state'] !== 'published' || !isPublicArticleRole(article['roleNeeded'])) return undefined;
  if (!Array.isArray(article['tenants']) || !article['tenants'].includes(siteKey)) return undefined;
  const slug = articleSlug(section);
  try {
    return slug ? `${origin}/news-artikel?slug=${encodeURIComponent(slug)}` : undefined;
  } catch {
    return undefined;    // no valid unicode
  }
}
