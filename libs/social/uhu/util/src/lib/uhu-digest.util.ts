import { zurichStoreDateTime } from '@okr/shared-util-core';
import type { UhuLibraryEntryModel } from '@okr/shared-models';

export const UHU_DIGEST_DAYS = 7;
export const UHU_FOLLOW_TOPICS_MAX = 20;

const DAY_MS = 24 * 60 * 60 * 1000;

/** StoreDateTime (Zurich) of `scheduled` minus 7 days: entries published after it are «new» in the digest. */
export function digestWindowStart(scheduled: Date): string {
  return zurichStoreDateTime(new Date(scheduled.getTime() - UHU_DIGEST_DAYS * DAY_MS));
}

/** Published, not archived entries of a followed topic that someone else wrote, newest first. */
export function selectDigestEntries(entries: UhuLibraryEntryModel[], topicKeys: string[], personKey: string): UhuLibraryEntryModel[] {
  return entries
    .filter((e) => e.state === 'published' && !e.isArchived && e.authorPersonKey !== personKey && (e.topicKeys ?? []).some((t) => topicKeys.includes(t)))
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}

export function uhuDigestMessage(titles: string[]): { title: string; body: string } {
  const title = 'Neu in der UHU-Bibliothek';
  if (titles.length === 0) return { title, body: '' };
  if (titles.length === 1) return { title, body: `«${titles[0]}» ist neu in einem Thema, dem du folgst.` };
  const listed = titles.slice(0, 3).map((t) => `«${t}»`).join(', ');
  const more = titles.length > 3 ? ' und weitere' : '';
  return { title, body: `${titles.length} neue Beiträge in Themen, denen du folgst: ${listed}${more}` };
}

/** Adds the key when absent, removes it when present; sorted, no duplicates. */
export function toggleFollowTopic(topicKeys: string[], key: string): string[] {
  const set = new Set(topicKeys);
  if (set.has(key)) set.delete(key);
  else set.add(key);
  return [...set].sort();
}
