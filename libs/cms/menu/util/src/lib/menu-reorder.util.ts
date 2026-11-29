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
