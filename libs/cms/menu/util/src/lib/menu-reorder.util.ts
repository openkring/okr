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
