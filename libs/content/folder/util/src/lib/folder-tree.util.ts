import { FolderModel } from '@okr/shared-models';

/** One row of the folder list, flattened from the folder hierarchy in display order. */
export interface FolderTreeRow {
  folder: FolderModel;
  /** 0 = top-level folder, 1 = its subfolder, … — drives the indentation. */
  depth: number;
  /** false for an ancestor that is only shown so a matching subfolder keeps its context. */
  isMatch: boolean;
}

/**
 * Flatten folders into a parent-first tree: every top-level folder, directly followed by its
 * subfolders (recursively), siblings sorted by name.
 *
 * Parent rule: a folder sits under `parents[0]` — the same parent the breadcrumb and the album
 * page use. A folder whose parent is missing from `folders` (archived, other tenant, deleted)
 * is shown as a top-level folder rather than hidden. A folder that lists several parents is
 * shown once, under the first one. Cycles in `parents` never loop: each folder is emitted once.
 *
 * Filtering: when `isMatch` is given, a folder is shown if it matches OR if one of its
 * descendants matches — so a matching subfolder keeps its ancestors visible as context
 * (`isMatch: false` on those rows). The subfolders of a matching folder are not added unless
 * they match themselves.
 *
 * @param folders all folders to show
 * @param isMatch predicate for the current filter; default: every folder matches
 */
export function buildFolderTreeRows(folders: FolderModel[], isMatch: (folder: FolderModel) => boolean = () => true, ascending = true): FolderTreeRow[] {
  const byKey = new Map<string, FolderModel>();
  for (const folder of folders) {
    if (!byKey.has(folder.okey)) byKey.set(folder.okey, folder);
  }
  const unique = [...byKey.values()];

  const parentKeyOf = (folder: FolderModel): string | undefined => {
    const key = folder.parents?.[0];
    return key && key !== folder.okey && byKey.has(key) ? key : undefined;
  };

  const children = new Map<string, FolderModel[]>();
  const roots: FolderModel[] = [];
  for (const folder of unique) {
    const parentKey = parentKeyOf(folder);
    if (parentKey === undefined) {
      roots.push(folder);
    } else {
      const siblings = children.get(parentKey) ?? [];
      siblings.push(folder);
      children.set(parentKey, siblings);
    }
  }

  // visible = matches plus all of their ancestors
  const matches = new Set<string>();
  const visible = new Set<string>();
  for (const folder of unique) {
    if (!isMatch(folder)) continue;
    matches.add(folder.okey);
    let key: string | undefined = folder.okey;
    while (key !== undefined && !visible.has(key)) {
      visible.add(key);
      const current = byKey.get(key);
      key = current ? parentKeyOf(current) : undefined;
    }
  }

  const rows: FolderTreeRow[] = [];
  const emitted = new Set<string>();
  const walk = (folder: FolderModel, depth: number): void => {
    if (emitted.has(folder.okey)) return;
    emitted.add(folder.okey);
    if (!visible.has(folder.okey)) return; // its descendants can't be visible either
    rows.push({ folder, depth, isMatch: matches.has(folder.okey) });
    for (const child of sortFoldersByName(children.get(folder.okey) ?? [], ascending)) walk(child, depth + 1);
  };

  for (const root of sortFoldersByName(roots, ascending)) walk(root, 0);
  // folders caught in a parent cycle have no root above them — show each cycle from its first folder
  for (const folder of sortFoldersByName(unique, ascending)) walk(folder, 0);
  return rows;
}

/**
 * Stable sibling order: by name (German collation, case-insensitive, numeric so «9» precedes «10»), then by
 * key. `ascending = false` reverses it — FolderModel has no date, so «newest first» for folders named by
 * year or date («2025», «2026-05 Regatta») is the descending name order.
 */
export function sortFoldersByName(folders: FolderModel[], ascending = true): FolderModel[] {
  const dir = ascending ? 1 : -1;
  return [...folders].sort((a, b) => dir * (
    (a.name ?? '').localeCompare(b.name ?? '', 'de', { sensitivity: 'base', numeric: true }) || a.okey.localeCompare(b.okey)));
}

/**
 * The folders at the top of the tenant's folder tree — what the virtual root folder of the file
 * browser shows (spec 1.189). Same parent rule as `buildFolderTreeRows`: a folder without a
 * parent, or whose `parents[0]` is not among `folders` (archived, other tenant, deleted), is a
 * root folder; a parent cycle shows up once, from its first folder. Sorted by name.
 */
export function rootFolders(folders: FolderModel[]): FolderModel[] {
  return buildFolderTreeRows(folders).filter(row => row.depth === 0).map(row => row.folder);
}

/**
 * The okeys of every folder below `startKey` (not `startKey` itself), at any depth. Parent rule
 * as everywhere: a folder sits under `parents[0]`. Cycle-safe: each folder is visited once.
 * `startKey` = the virtual root (`root`) → every folder.
 */
export function descendantFolderKeys(folders: FolderModel[], startKey: string): Set<string> {
  if (startKey === 'root') return new Set(folders.map(f => f.okey));
  const children = new Map<string, string[]>();
  for (const folder of folders) {
    const parent = folder.parents?.[0];
    if (!parent || parent === folder.okey) continue;
    children.set(parent, [...(children.get(parent) ?? []), folder.okey]);
  }
  const result = new Set<string>();
  const stack = [...(children.get(startKey) ?? [])];
  while (stack.length) {
    const key = stack.pop() as string;
    if (result.has(key) || key === startKey) continue;
    result.add(key);
    stack.push(...(children.get(key) ?? []));
  }
  return result;
}

/**
 * The okeys of the empty folders: no file in the folder itself and none in any folder below it (parent
 * rule `parents[0]`, as everywhere). A folder whose only sub-folders are empty is empty too. Cycle-safe.
 * @param fileCounts files per folder okey (a file in several folders counts in each)
 */
export function emptyFolderKeys(folders: FolderModel[], fileCounts: ReadonlyMap<string, number>): Set<string> {
  const keys = new Set(folders.map(f => f.okey));
  const children = new Map<string, string[]>();
  for (const folder of folders) {
    const parent = folder.parents?.[0];
    if (!parent || parent === folder.okey || !keys.has(parent)) continue;
    children.set(parent, [...(children.get(parent) ?? []), folder.okey]);
  }
  const hasFiles = new Map<string, boolean>();
  const visit = (key: string, path: Set<string>): boolean => {
    const known = hasFiles.get(key);
    if (known !== undefined) return known;
    if (path.has(key)) return false; // a cycle adds no files
    path.add(key);
    let result = (fileCounts.get(key) ?? 0) > 0;
    for (const child of children.get(key) ?? []) {
      if (visit(child, path)) result = true;
    }
    path.delete(key);
    hasFiles.set(key, result);
    return result;
  };
  return new Set([...keys].filter(key => !visit(key, new Set())));
}

/** A row of the collapsible folder tree: the tree row plus whether it has sub-folders shown below it. */
export interface CollapsibleTreeRow extends FolderTreeRow {
  hasChildren: boolean;
}

/**
 * The rows of a collapsible tree: every row of `rows` (in `buildFolderTreeRows` order) whose ancestors are
 * all expanded, each marked whether it has sub-folders. A folder in `collapsed` keeps its row and hides
 * everything below it.
 */
export function visibleTreeRows(rows: FolderTreeRow[], collapsed: ReadonlySet<string>): CollapsibleTreeRow[] {
  const result: CollapsibleTreeRow[] = [];
  let hideBelow = Number.POSITIVE_INFINITY; // depth of the collapsed ancestor whose subtree is being skipped
  rows.forEach((row, i) => {
    if (row.depth > hideBelow) return;
    hideBelow = Number.POSITIVE_INFINITY;
    const hasChildren = (rows[i + 1]?.depth ?? -1) > row.depth;
    result.push({ ...row, hasChildren });
    if (hasChildren && collapsed.has(row.folder.okey)) hideBelow = row.depth;
  });
  return result;
}

/**
 * The folders that start collapsed: every folder with sub-folders, except the ones on the path to
 * `selectedKey`, so the folder on screen is always visible in the tree.
 */
export function initiallyCollapsed(rows: FolderTreeRow[], selectedKey: string): Set<string> {
  const withChildren = new Set(rows.filter((row, i) => (rows[i + 1]?.depth ?? -1) > row.depth).map(r => r.folder.okey));
  const index = rows.findIndex(r => r.folder.okey === selectedKey);
  if (index >= 0) {
    // walk up: the nearest earlier row with a smaller depth is the parent
    let depth = rows[index].depth;
    for (let i = index - 1; i >= 0 && depth > 0; i--) {
      if (rows[i].depth < depth) {
        withChildren.delete(rows[i].folder.okey);
        depth = rows[i].depth;
      }
    }
  }
  return withChildren;
}
