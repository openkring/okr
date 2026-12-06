import { MAX_MENU_DEPTH } from '@okr/cms-menu-util';
import { MenuItemModel, WebsiteNode } from '@okr/shared-models';

/** One visible-or-hidden line of the flattened sitemap tree (app menus or website nodes). */
export interface SitemapRow {
  /** Path id: ancestor keys + own key joined by '/', unique per occurrence. */
  id: string;
  /** Menu name | website node id. */
  key: string;
  /** Path id of the parent row; null = top level (app: below the root row). */
  parentId: string | null;
  depth: number;
  /** May adopt children (app: action 'sub'; web: non-archived 'menu'). */
  isContainer: boolean;
  /** False for the app root row and the website home row. */
  isDraggable: boolean;
  /** True for a deactivated row and every row below it (greyed in the tree). */
  underDisabled: boolean;
}

/** Target of a drop: the new parent and the position among that parent's draggable children. */
export interface SitemapDrop {
  parentId: string | null;
  index: number;
}

/** Rows whose ancestors are all open (a row is hidden when any ancestor is not in `open`). */
export function visibleRows(rows: SitemapRow[], open: ReadonlySet<string>): SitemapRow[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const isShown = (r: SitemapRow): boolean => {
    let parentId = r.parentId;
    while (parentId !== null) {
      if (!open.has(parentId)) return false;
      parentId = byId.get(parentId)?.parentId ?? null;
    }
    return true;
  };
  return rows.filter(isShown);
}

/** The id itself plus all of its descendants. */
export function subtreeIds(rows: SitemapRow[], id: string): Set<string> {
  const result = new Set<string>([id]);
  // Parents are not guaranteed to precede children, so iterate to a fixed point.
  let grew = true;
  while (grew) {
    grew = false;
    for (const r of rows) {
      if (r.parentId !== null && result.has(r.parentId) && !result.has(r.id)) {
        result.add(r.id);
        grew = true;
      }
    }
  }
  return result;
}

/** Position of `list[at]` among the draggable rows sharing its parent (non-draggable rows are never counted). */
function draggableIndex(list: SitemapRow[], at: number): number {
  const parentId = list[at].parentId;
  let n = 0;
  for (let i = 0; i < at; i++) {
    if (list[i].parentId === parentId && list[i].isDraggable) n++;
  }
  return n;
}

/**
 * Map a CDK drag-drop (previousIndex `from`, currentIndex `to`, both over `visible`) onto a target
 * parent and sibling index. The dragged row's subtree is expected to be hidden already.
 * undefined = nothing changes, 'refused' = dropped into its own subtree.
 */
export function resolveDrop(
  visible: SitemapRow[],
  open: ReadonlySet<string>,
  from: number,
  to: number,
): SitemapDrop | 'refused' | undefined {
  const dragged = visible[from];
  if (!dragged || !dragged.isDraggable || from === to) return undefined;

  const rest = visible.filter((_, i) => i !== from);
  // A drop above a non-draggable top row (root/home) counts as dropped directly below it.
  const aboveIndex = Math.min(to, rest.length) - 1;
  const above = aboveIndex >= 0 ? rest[aboveIndex] : rest[0]?.isDraggable === false ? rest[0] : undefined;

  let drop: SitemapDrop;
  if (!above) {
    drop = { parentId: null, index: 0 };
  } else if (!above.isDraggable) {
    // Non-draggable top rows (app root, website home) are never displaced: drop lands directly below them.
    drop =
      above.isContainer && open.has(above.id)
        ? { parentId: above.id, index: 0 }
        : { parentId: null, index: 0 };
  } else if (above.isContainer && open.has(above.id)) {
    drop = { parentId: above.id, index: 0 };
  } else {
    drop = { parentId: above.parentId, index: draggableIndex(rest, rest.indexOf(above)) + 1 };
  }

  if (drop.parentId !== null && subtreeIds(visible, dragged.id).has(drop.parentId)) return 'refused';

  if (drop.parentId === dragged.parentId && drop.index === draggableIndex(visible, from)) return undefined;
  return drop;
}

/** A sitemap row of the app menus: the menu document and the name of the menu that lists it. */
export interface AppSitemapRow extends SitemapRow {
  item: MenuItemModel;
  /** Name of the parent menu document ('' for the root row). */
  parentName: string;
  /** The entry itself is deactivated (`isDisabled`). */
  isDisabled: boolean;
}

/**
 * Flat pre-order rows of the app menu below `root` (render order). The first row is the root itself
 * (not draggable). Context menus and unknown names are skipped; cycles and runaway depth are cut
 * off the same way `buildAppMenuTree` does.
 */
export function buildAppSitemapRows(root: MenuItemModel, items: MenuItemModel[]): AppSitemapRow[] {
  const byName = new Map<string, MenuItemModel>();
  for (const i of items) if (!byName.has(i.name)) byName.set(i.name, i);
  const rows: AppSitemapRow[] = [
    { id: root.name, key: root.name, parentId: null, depth: 0, isContainer: true, isDraggable: false, underDisabled: root.isDisabled === true, item: root, parentName: '', isDisabled: root.isDisabled === true },
  ];
  const walk = (parent: MenuItemModel, parentId: string, depth: number, visited: Set<string>, parentDisabled: boolean): void => {
    if (depth > MAX_MENU_DEPTH) return;
    const next = new Set(visited).add(parent.name);
    for (const name of parent.menuItems ?? []) {
      if (next.has(name)) continue;
      const item = byName.get(name);
      if (!item || item.action === 'context') continue;
      const id = `${parentId}/${name}`;
      const isDisabled = item.isDisabled === true;
      rows.push({ id, key: name, parentId, depth, isContainer: item.action === 'sub', isDraggable: true, underDisabled: parentDisabled || isDisabled, item, parentName: parent.name, isDisabled });
      if (item.action === 'sub') walk(item, id, depth + 1, next, parentDisabled || isDisabled);
    }
  };
  walk(root, root.name, 1, new Set(), root.isDisabled === true);
  return rows;
}

/** A sitemap row of the website: the node and the id of the node that contains it. */
export interface WebSitemapRow extends SitemapRow {
  node: WebsiteNode;
  parentNodeId: string | null;
  /** The node itself is hidden (`hidden`). */
  hidden: boolean;
}

/** Flat pre-order rows of the website navigation, led by the (non-draggable) home row when there is one. */
export function buildWebSitemapRows(home: WebsiteNode | undefined, nav: WebsiteNode[]): WebSitemapRow[] {
  const rows: WebSitemapRow[] = [];
  if (home) {
    rows.push({ id: home.id, key: home.id, parentId: null, depth: 0, isContainer: false, isDraggable: false, underDisabled: false, node: home, parentNodeId: null, hidden: false });
  }
  const walk = (nodes: WebsiteNode[], parentId: string | null, depth: number, parentHidden: boolean): void => {
    for (const node of nodes) {
      const hidden = node.hidden === true;
      const id = parentId === null ? node.id : `${parentId}/${node.id}`;
      const isContainer = node.type === 'menu' && !node.isArchived;
      rows.push({ id, key: node.id, parentId, depth, isContainer, isDraggable: true, underDisabled: parentHidden || hidden, node, parentNodeId: parentId === null ? null : (parentId.split('/').pop() as string), hidden });
      if (node.children?.length) walk(node.children, id, depth + 1, parentHidden || hidden);
    }
  };
  walk(nav, null, 0, false);
  return rows;
}

/**
 * Id of the synthetic «Startseite» row. The home page (`homePageKey`) is not part of `nav` (design 1.153
 * §5.1: the logo links to '/'), so the sitemap draws it as a fixed first row. The web graph of
 * `MenuGraphStore` emits a node with the same id.
 */
export const HOME_NODE_ID = '__home';

/** The icon of a website row: home for the home row, else by node type (website nodes carry no icon). */
export function webIcon(node: WebsiteNode): string {
  if (node.id === HOME_NODE_ID) return 'home';
  switch (node.type) {
    case 'menu':
      return 'folder';
    case 'page':
      return 'document';
    default:
      return 'link';
  }
}

/** The icon of an app menu row: its own, else a fallback by action. */
export function rowIcon(item: MenuItemModel): string {
  if (item.icon) return item.icon;
  switch (item.action) {
    case 'sub':
      return 'folder';
    case 'browse':
      return 'link';
    case 'navigate':
      return 'document';
    default:
      return 'menu';
  }
}
