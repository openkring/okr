import type { MenuItemModel } from '@okr/shared-models';

/**
 * Reorders the visible children of a menu and writes them back into the stored child list.
 * Hidden names (in `stored` but not in `visible`) keep their slots; the reordered visible
 * names fill the slots that held visible names, in order. Returns a new array.
 */
export function reorderMenuChildren(stored: string[], visible: string[], from: number, to: number): string[] {
  if (from === to || from < 0 || from >= visible.length) return [...stored];
  if (visible.some((name) => !stored.includes(name))) return [...stored];
  const reordered = [...visible];
  const [moved] = reordered.splice(from, 1);
  reordered.splice(Math.max(0, Math.min(to, reordered.length)), 0, moved);
  const visibleSet = new Set(visible);
  let next = 0;
  return stored.map((name) => (visibleSet.has(name) ? reordered[next++] : name));
}

/**
 * Plans a drag-and-drop reorder of one parent's visible children: returns the parent's new
 * `menuItems`, or `undefined` when nothing would change (same slot, out of range, or the
 * result equals the stored list) so the caller can skip the write.
 */
export function planMenuReorder(parent: MenuItemModel, visibleNames: string[], from: number, to: number): string[] | undefined {
  const stored = parent.menuItems ?? [];
  const next = reorderMenuChildren(stored, visibleNames, from, to);
  const unchanged = next.length === stored.length && next.every((name, i) => name === stored[i]);
  return unchanged ? undefined : next;
}

/** The new `menuItems` of the old and the new parent after a cross-parent move. */
export interface MenuMovePlan {
  from: string[];
  to: string[];
}

/**
 * Plans moving the menu entry `name` from one parent to another. `index` is the position among
 * `toVisibleNames` (the visible children of the new parent, without the moved name). The name is
 * inserted before the stored slot of `toVisibleNames[index]`, after the stored slot of the last
 * visible name when `index === toVisibleNames.length`, or appended when there is no visible child.
 * Hidden names keep their slots in both parents. Returns `undefined` for the same parent (use
 * `planMenuReorder`), when `name` is not in `fromParent`, or when `toParent` already lists it
 * (a duplicate reference would render twice).
 */
export function planMenuMove(
  name: string,
  fromParent: MenuItemModel,
  toParent: MenuItemModel,
  toVisibleNames: string[],
  index: number,
): MenuMovePlan | undefined {
  if (fromParent === toParent || fromParent.name === toParent.name) return undefined;
  const fromStored = fromParent.menuItems ?? [];
  const toStored = toParent.menuItems ?? [];
  if (!fromStored.includes(name) || toStored.includes(name)) return undefined;

  const from = fromStored.filter((n: string) => n !== name);
  const to = [...toStored];
  const at = Math.max(0, Math.min(index, toVisibleNames.length));
  let slot = to.length;
  if (toVisibleNames.length > 0) {
    const isBefore = at < toVisibleNames.length;
    const i = to.indexOf(toVisibleNames[isBefore ? at : at - 1]);
    // a visible name that is no longer stored (stale or concurrent edit): append
    slot = i < 0 ? to.length : isBefore ? i : i + 1;
  }
  to.splice(slot, 0, name);
  return { from, to };
}
