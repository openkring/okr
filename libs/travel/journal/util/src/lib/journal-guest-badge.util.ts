/** The most marks the server takes in one request; more are refused. */
export const GUEST_MARKS_MAX = 500;

export type GuestBadge = 'new' | 'changed';

/**
 * The content marks of the loaded footprints, as `visit` sends them back: the newest by date when there are too many.
 * undefined when the server sent none (an older one).
 */
export function guestMarksOf(footprints: { key: string; mark?: string; date: string; time: string }[]): Record<string, string> | undefined {
  const marked = footprints.flatMap(({ key, mark, date, time }) => (mark ? [{ key, mark, at: `${date}${time}` }] : []));
  if (marked.length === 0 && footprints.length > 0) return undefined;
  const newest = marked.sort((a, b) => (a.at === b.at ? 0 : a.at > b.at ? -1 : 1)).slice(0, GUEST_MARKS_MAX);
  return Object.fromEntries(newest.map(({ key, mark }) => [key, mark]));
}

export function guestBadgeOf(changes: { new: string[]; changed: string[] }, footprintKey: string): GuestBadge | undefined {
  if (changes.new.includes(footprintKey)) return 'new';
  return changes.changed.includes(footprintKey) ? 'changed' : undefined;
}
