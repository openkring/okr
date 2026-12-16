import { ExtractError } from './extract-error';
import { type PageContent, pickExtraPages, toPageContent } from './page-content.util';
import type { FetchedResource, WebFetcher } from './web-fetch';

const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_EXTRA_PAGES = 5;

type Fetcher = Pick<WebFetcher, 'fetch'>;
export interface SiteContent { pages: PageContent[]; movedTo: string }

/** The page as text, in the charset of the header or the first meta tag. */
function decodeHtml(resource: FetchedResource): string {
  const head = resource.body.subarray(0, 2048).toString('latin1');
  const charset = /charset=["']?([\w-]+)/i.exec(resource.contentType)?.[1] ?? /<meta[^>]{0,200}charset=["']?([\w-]+)/i.exec(head)?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(charset).decode(resource.body);
  } catch {
    return resource.body.toString('utf8');
  }
}

async function readPage(url: string, fetcher: Fetcher): Promise<{ page: PageContent; movedTo: string }> {
  const resource = await fetcher.fetch(url, MAX_PAGE_BYTES);
  if (!/^(text\/html|application\/xhtml\+xml)/i.test(resource.contentType.trim())) throw new ExtractError('noText');
  return { page: toPageContent(decodeHtml(resource), resource.url), movedTo: resource.movedTo };
}

/** https first; only a stored `http:` address that cannot be reached that way is read over http. */
async function readStart(stored: string, fetcher: Fetcher): Promise<{ page: PageContent; movedTo: string }> {
  const raw = stored.trim();
  if (!raw) throw new ExtractError('invalid');
  const isHttp = /^http:\/\//i.test(raw);
  const secure = isHttp ? raw.replace(/^http:/i, 'https:') : /^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    return await readPage(secure, fetcher);
  } catch (e) {
    const code = e instanceof ExtractError ? e.code : 'failed';
    if (isHttp && (code === 'unavailable' || code === 'insecure' || code === 'gone')) return readPage(raw, fetcher);
    throw e;
  }
}

/** The given page plus up to five related pages of the same host (spec 1.230 §4 step 3). */
export async function readSite(storedUrl: string, fetcher: Fetcher): Promise<SiteContent> {
  const { page, movedTo } = await readStart(storedUrl, fetcher);
  const extra = await Promise.allSettled(pickExtraPages(page, MAX_EXTRA_PAGES).map((url) => readPage(url, fetcher)));
  const pages = [page, ...extra.flatMap((r) => (r.status === 'fulfilled' ? [r.value.page] : []))].filter((p) => p.text.length > 0);
  if (pages.length === 0) throw new ExtractError('noText');
  return { pages, movedTo };
}
