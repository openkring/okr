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
