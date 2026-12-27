import { Router } from '@angular/router';

import { isAppRouteHref } from '@okr/cms-section-util';
import { AppNavigationService, navigateByUrl } from '@okr/shared-util-angular';

/**
 * Opens a link in the text of a section («<a href="/private/…">») through the router; the browser would load the whole app
 * anew. Everything else is left to the browser: a new tab (target, modifier key, middle button), a download, a website
 * link, and a click that is already handled (the editor, a routerLink). Back leads to the page with the link.
 */
export function followTextLink(router: Router, appNavigationService: AppNavigationService, event: MouseEvent): void {
  if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
  const href = link?.getAttribute('href');
  const target = link?.getAttribute('target');
  if (!link || !href || !isAppRouteHref(href) || (target && target !== '_self') || link.hasAttribute('download')) return;
  event.preventDefault();
  if (router.url === href) return;
  appNavigationService.resetLinkHistory(router.url);
  appNavigationService.pushLink(href);
  void navigateByUrl(router, href);
}
