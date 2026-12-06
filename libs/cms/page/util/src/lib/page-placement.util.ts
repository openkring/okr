import { MenuItemModel, PageModel, WebsiteNode } from '@okr/shared-models';
import { newNodeId } from '@okr/cms-website-util';

export type { PlacementParentOption } from '@okr/cms-menu-util';

/** Where the new-page dialog places the page's menu entry (spec 1.203 §5.5). */
export type PageMenuTarget = 'app' | 'website' | 'none';

/** The «Menüeintrag» card of the new-page dialog: form-only state, never stored on the page. */
export interface PageMenuPlacement {
  target: PageMenuTarget;
  /** app: the parent menu's name; website: the parent menu node id, '' = top level */
  parentId: string;
  label: string;
}

/** Dismiss data of `PageEditModal`; `placement` only when the page was new. */
export interface PageEditResult {
  page: PageModel;
  placement?: PageMenuPlacement;
}

/**
 * The app menu entry for a new page: a deactivated `navigate` item named after the page key. A private page
 * is linked under /private for registered users, a public one under /public for everyone.
 */
export function newAppMenuEntry(pageKey: string, page: PageModel, label: string, tenantId: string): MenuItemModel {
  const entry = new MenuItemModel(tenantId);
  entry.name = pageKey;
  entry.action = 'navigate';
  entry.url = page.isPrivate ? `/private/${pageKey}` : `/public/${pageKey}`;
  entry.label = label;
  entry.icon = 'document';
  entry.roleNeeded = page.isPrivate ? 'registered' : 'public';
  entry.isDisabled = true;
  return entry;
}

/** The website node for a new page: a page node, hidden from the navigation until it is switched on. */
export function newWebPageNode(pageKey: string, label: string, slug: string): WebsiteNode {
  return { id: newNodeId(), type: 'page', label, pageKey, slug, hidden: true };
}
