import { UhuEntryKind, UhuHelperModel, UhuLibraryEntryModel } from '@okr/shared-models';

import type { UhuI18n } from './uhu-i18n';

/** An entry is «möglicherweise veraltet» when it is more than this many minor versions behind the app. */
export const UHU_STALE_MINOR_GAP = 2;
/** The average of an entry shows from its third rating. */
export const UHU_ENTRY_AVERAGE_MIN_RATINGS = 3;

interface MajorMinor {
  major: number;
  minor: number;
}

function parseMajorMinor(version: string): MajorMinor | undefined {
  const m = /^(\d+)\.(\d+)(?:\.\d+)*$/.exec((version ?? '').trim());
  return m ? { major: Number(m[1]), minor: Number(m[2]) } : undefined;
}

/** `'7.66.3'` -> `'7.66'`; '' for anything unparsable. */
export function kringMinor(version: string): string {
  const v = parseMajorMinor(version);
  return v ? `${v.major}.${v.minor}` : '';
}

/** More than 2 minor versions behind, or another major. An unknown version gives no warning. */
export function isEntryStale(kringVersion: string, currentVersion: string): boolean {
  const entry = parseMajorMinor(kringVersion);
  const current = parseMajorMinor(currentVersion);
  if (!entry || !current) return false;
  if (entry.major !== current.major) return true;
  return current.minor - entry.minor > UHU_STALE_MINOR_GAP;
}

/** The average rating, or undefined below 3 ratings. */
export function entryAverage(entry: Pick<UhuLibraryEntryModel, 'ratingCount' | 'ratingSum'>): number | undefined {
  return entry.ratingCount >= UHU_ENTRY_AVERAGE_MIN_RATINGS ? entry.ratingSum / entry.ratingCount : undefined;
}

export interface UhuEntryFilter {
  topic?: string;
  language?: string;
  kind?: UhuEntryKind;
  text?: string;
}

export function filterEntries(entries: UhuLibraryEntryModel[], f: UhuEntryFilter): UhuLibraryEntryModel[] {
  const text = (f.text ?? '').trim().toLowerCase();
  return entries.filter(
    (e) =>
      (!f.topic || e.topicKeys.includes(f.topic)) &&
      (!f.language || e.language === f.language) &&
      (!f.kind || e.kind === f.kind) &&
      (!text || e.title.toLowerCase().includes(text) || e.summary.toLowerCase().includes(text)),
  );
}

/** `best` puts entries without an average last; ties by `publishedAt` descending. Returns a new array. */
export function sortEntries(entries: UhuLibraryEntryModel[], by: 'newest' | 'best'): UhuLibraryEntryModel[] {
  const newest = (a: UhuLibraryEntryModel, b: UhuLibraryEntryModel) => b.publishedAt.localeCompare(a.publishedAt);
  return [...entries].sort((a, b) => {
    if (by === 'newest') return newest(a, b);
    const x = entryAverage(a);
    const y = entryAverage(b);
    if (x === undefined && y === undefined) return newest(a, b);
    if (x === undefined) return 1;
    if (y === undefined) return -1;
    return y - x || newest(a, b);
  });
}

/** Firestore reads skip the model defaults (memory: reads skip defaults): coalesce what the screens rely on. Returns a new object. */
export function normalizeLibraryEntry(e: UhuLibraryEntryModel): UhuLibraryEntryModel {
  return {
    ...e,
    topicKeys: e.topicKeys ?? [], title: e.title ?? '', summary: e.summary ?? '', body: e.body ?? '', videoUrl: e.videoUrl ?? '',
    publishedAt: e.publishedAt ?? '', reviewNote: e.reviewNote ?? '', thanksCount: e.thanksCount ?? 0, ratingCount: e.ratingCount ?? 0, ratingSum: e.ratingSum ?? 0,
  };
}

/** What the author sees of an own entry: `rejected` is a `draft` a moderator returned with a note (spec 1.188 Q4). */
export type UhuEntryStatus = 'draft' | 'review' | 'rejected' | 'published' | 'hidden';

/**
 * The status of an entry for its author. Judged by `state` alone, never by `publishedAt` (a rejected entry keeps its
 * old stamp); a `draft` with a non-empty `reviewNote` is `rejected`.
 */
export function uhuEntryStatus(entry: Pick<UhuLibraryEntryModel, 'state' | 'reviewNote'>): UhuEntryStatus {
  switch (entry.state) {
    case 'review': return 'review';
    case 'published': return 'published';
    case 'hidden': return 'hidden';
    default: return (entry.reviewNote ?? '').trim() !== '' ? 'rejected' : 'draft';
  }
}

/** The labels `uhuEntryStatusLabel` reads (the store's resolved `UhuI18n`). */
export type UhuEntryStatusLabels = Pick<UhuI18n, 'entry_in_review' | 'entry_rejected' | 'entry_state_published' | 'entry_state_hidden' | 'entry_state_draft'>;

/** The author's label of an own entry: «Entwurf», «Wird geprüft», «Zurückgegeben», «Veröffentlicht» or «Ausgeblendet». */
export function uhuEntryStatusLabel(i18n: UhuEntryStatusLabels, entry: Pick<UhuLibraryEntryModel, 'state' | 'reviewNote'>): string {
  switch (uhuEntryStatus(entry)) {
    case 'review': return i18n.entry_in_review();
    case 'rejected': return i18n.entry_rejected();
    case 'published': return i18n.entry_state_published();
    case 'hidden': return i18n.entry_state_hidden();
    default: return i18n.entry_state_draft();
  }
}

/** Every helper with a 1LS profile that is not hidden by moderation may submit an entry for review (spec 1.188 §10). */
export function canSubmitEntry(helper: UhuHelperModel | undefined): boolean {
  return !!helper && helper.level === '1ls' && helper.isArchived !== true;
}

/** The library list route; an entry page is `getUhuLibraryEntryPath(key)` (the functions' push links use the same). */
export const UHU_LIBRARY_PATH = '/private/uhu/library';

export function getUhuLibraryEntryPath(key: string): string {
  return `${UHU_LIBRARY_PATH}/${encodeURIComponent(key)}`;
}

/** What a CMS section of the library shows by default, and at most. */
export const UHU_LIBRARY_SECTION_MAX_DEFAULT = 6;
export const UHU_LIBRARY_SECTION_MAX_LIMIT = 50;

/** The configured count as a whole number from 1 to the limit; anything unusable gives the default. */
export function clampSectionMax(max: unknown): number {
  const n = typeof max === 'number' ? max : Number(max);
  if (!Number.isFinite(n) || n < 1) return UHU_LIBRARY_SECTION_MAX_DEFAULT;
  return Math.min(Math.floor(n), UHU_LIBRARY_SECTION_MAX_LIMIT);
}

export interface UhuLibrarySectionOptions {
  /** an entry of any of these topics is shown; [] = every topic */
  topicKeys?: string[];
  sort?: 'newest' | 'best';
  max?: unknown;
}

/**
 * The entries of a library section (spec 1.188 §14.8): of any configured topic, sorted, at most `max` of them.
 * An unknown sort falls back to `newest`. Returns a new array.
 */
export function selectSectionEntries(entries: UhuLibraryEntryModel[], options: UhuLibrarySectionOptions): UhuLibraryEntryModel[] {
  const topics = options.topicKeys ?? [];
  const ofTopics = topics.length === 0 ? entries : entries.filter((e) => (e.topicKeys ?? []).some((t) => topics.includes(t)));
  return sortEntries(ofTopics, options.sort === 'best' ? 'best' : 'newest').slice(0, clampSectionMax(options.max));
}

/** The fields of a library entry a moderator reviews: what readers would see once it is published. */
export type UhuEntryContent = Pick<UhuLibraryEntryModel,
  'kind' | 'title' | 'summary' | 'body' | 'videoUrl' | 'videoDocumentKey' | 'topicKeys' | 'language' | 'tags' | 'authorName' | 'allowKringReuse'>;

/**
 * SHA-256 (hex) of the reviewed content of an entry (spec 1.188 Q2). The moderation page sends the fingerprint of
 * the version the moderator read; `reviewUhuEntry` approves only when the stored entry still has it, so an author
 * cannot swap the text between the moderator's reading and the approval. Missing fields count as their defaults.
 * Uses Web Crypto (`globalThis.crypto.subtle`), available in browsers and Node 20+.
 */
export async function uhuEntryFingerprint(entry: Partial<UhuEntryContent>): Promise<string> {
  const content = JSON.stringify([
    entry.kind ?? 'guide', entry.title ?? '', entry.summary ?? '', entry.body ?? '', entry.videoUrl ?? '',
    entry.videoDocumentKey ?? '', entry.topicKeys ?? [], entry.language ?? 'de', entry.tags ?? '',
    entry.authorName ?? '', entry.allowKringReuse === true,
  ]);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
