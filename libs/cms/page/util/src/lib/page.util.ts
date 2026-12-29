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
/**
 * The position of a section in the sections of a page, or -1 when the page does not list it.
 * A page may list a section with the tenant placeholder (`@TID@_impressum`) while the section itself
 * carries the resolved key (`p13_impressum`); an exact match wins over a resolved one.
 */
export function findSectionIndex(sections: string[] | undefined, sectionKey: string, tenantId: string): number {
  const keys = sections ?? [];
  const exact = keys.indexOf(sectionKey);
  if (exact >= 0) return exact;
  const resolve = (key: string) => key.replace('@TID@', tenantId);
  return keys.findIndex(key => resolve(key) === resolve(sectionKey));
}
