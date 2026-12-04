import { UhuEntryKind, UhuHelperModel, UhuLibraryEntryModel } from '@okr/shared-models';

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

/** Every helper with a 1LS profile that is not hidden by moderation may publish (spec 1.188 §10). */
export function canPublishEntry(helper: UhuHelperModel | undefined): boolean {
  return !!helper && helper.level === '1ls' && helper.isArchived !== true;
}
