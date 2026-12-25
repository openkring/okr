import { PageModel } from '@okr/shared-models';
import { buildSearchTokens, isType } from '@okr/shared-util-core';

export function isPage(page: unknown, tenantId: string): page is PageModel {
  return isType(page, new PageModel(tenantId));
}

/**
 * The title a visitor reads: the page's title. The name is internal (often the technical id) and only
 * stands in for pages without a title, e.g. most group pages.
 */
export function getPageTitle(page: Pick<PageModel, 'title' | 'name'> | undefined): string {
  return page?.title?.trim() || page?.name || '';
}

/*-------------------------- search index --------------------------------*/
export function getPageIndex(page: PageModel): string {
  return 'n:' + page.name + ' k:' + page.okey + ' tt:' + buildSearchTokens(page.title);
}

export function getPageIndexInfo(): string {
  return 'n:ame k:ey tt:titleTokens';
}