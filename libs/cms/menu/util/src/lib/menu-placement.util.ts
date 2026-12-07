import { MenuItemModel } from '@okr/shared-models';

/** One choice of the «Unter» select in the new-page dialog (spec 1.203 §5.5). */
export interface PlacementParentOption {
  /** app: the parent's menu `name`; website: the menu node id, '' = top level */
  id: string;
  /** what the select shows, e.g. «Hauptmenü › Verein» */
  path: string;
}

/** Separator between the levels of a placement path. */
export const PLACEMENT_PATH_SEPARATOR = ' › ';

/**
 * The app menus a new page can be appended to: the main menu `root` and every non-archived `sub`
 * reachable from it, depth first in menu order. Other actions (context, navigate…) are not followed.
 * @param label the shown text of an item (the caller resolves i18n keys and names the root «Hauptmenü»)
 * @param include whether a sub may be offered (the tenant can see it); a refused sub hides its subtree too
 */
export function appParentOptions(
  root: MenuItemModel,
  items: MenuItemModel[],
  label: (item: MenuItemModel) => string,
  include: (item: MenuItemModel) => boolean = () => true,
): PlacementParentOption[] {
  const byName = new Map(items.map((i) => [i.name, i]));
  const options: PlacementParentOption[] = [];
  const visited = new Set<string>();
  const walk = (item: MenuItemModel, path: string): void => {
    visited.add(item.name);
    options.push({ id: item.name, path });
    for (const childName of item.menuItems ?? []) {
      const child = byName.get(childName);
      if (!child || child.action !== 'sub' || child.isArchived || visited.has(child.name) || !include(child)) continue;
      walk(child, path + PLACEMENT_PATH_SEPARATOR + label(child));
    }
  };
  walk(root, label(root));
  return options;
}
