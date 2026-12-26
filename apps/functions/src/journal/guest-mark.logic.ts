import { createHash } from 'node:crypto';

import { JournalGuestStats } from '@okr/shared-models';
import { isSameVisit } from '@okr/travel-journal-util';

import { isJournalKey } from './apply-journal-change.logic';

/*
 * New and changed footprints for a guest (spec 1.243). `view` gives every footprint a content mark, `visit` sends the
 * marks back; the marks of the previous visit are the baseline. A visit counts per guest here, not per device.
 */

/** Footprint key → content mark. */
export type GuestMarks = Record<string, string>;
export interface GuestChanges { new: string[]; changed: string[] }
export type GuestSeen = Pick<JournalGuestStats, 'seen' | 'baseline' | 'seenAt'>;

/**
 * The most marks of one request and of each stored map. With keys of at most 128 characters `seen` and `baseline`
 * stay below 160 kB together, far from Firestore's 1 MiB per document.
 */
export const MAX_MARKS = 500;

const MARK = /^[a-f0-9]{16}$/;
/** Firestore refuses field names of this form, `__proto__` among them. */
const RESERVED_KEY = /^__.*__$/;

/** Marks as a client sends them: untrusted. */
export function isGuestMarks(value: unknown): value is GuestMarks {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.length <= MAX_MARKS
    && entries.every(([key, mark]) => isJournalKey(key) && !RESERVED_KEY.test(key) && typeof mark === 'string' && MARK.test(mark));
}

/** JSON with sorted object keys; `undefined` values are left out, as in JSON. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value !== 'object' || value === null) return JSON.stringify(value) ?? 'null';
  const record = value as Record<string, unknown>;
  const fields = Object.keys(record).filter((k) => record[k] !== undefined).sort();
  return `{${fields.map((k) => `${JSON.stringify(k)}:${canonical(record[k])}`).join(',')}}`;
}

/**
 * One hex digit in front of every mark. Raise it whenever `footprintContent` covers something else than before: marks of
 * two versions say nothing about each other, so that not every footprint is «changed» for every guest after a release.
 */
export const MARK_VERSION = '1';

/** The version and the first 15 hex characters of a SHA-256 over the content, independent of the order of object keys. */
export function contentMark(content: unknown): string {
  return MARK_VERSION + createHash('sha256').update(canonical(content)).digest('hex').slice(0, 15);
}

/** What differs from the baseline, of the footprints in `marks`. No baseline = the first visit: nothing. */
export function guestChanges(baseline: GuestMarks | undefined, marks: GuestMarks): GuestChanges {
  const changes: GuestChanges = { new: [], changed: [] };
  if (!baseline) return changes;
  // a Map: a key such as `constructor` is found on every plain object
  const before = new Map(Object.entries(baseline));
  for (const [key, mark] of Object.entries(marks)) {
    const old = before.get(key);
    if (old === undefined) changes.new.push(key);
    else if (old !== mark && old[0] === mark[0]) changes.changed.push(key); // the first digit is the version
  }
  return changes;
}

/**
 * The stored badge state after a `visit` or `open`. `marks` undefined = `open`, or a page from before this version:
 * it only renews a running visit, so that the next call with marks still moves the baseline.
 */
export function planSeen(stored: GuestSeen, marks: GuestMarks | undefined, now: string): GuestSeen {
  const { seen, baseline, seenAt } = stored;
  const running = seenAt !== undefined && isSameVisit(seenAt, now);
  // requests can arrive out of order: time never runs backwards
  const at = seenAt !== undefined && seenAt > now ? seenAt : now;
  const kept: GuestSeen = { ...(seen ? { seen } : {}), ...(baseline ? { baseline } : {}), ...(seenAt ? { seenAt } : {}) };
  if (!marks) return running ? { ...kept, seenAt: at } : kept;
  if (!running) return { ...(seenAt !== undefined ? { baseline: seen ?? {} } : baseline ? { baseline } : {}), seen: marks, seenAt: at };
  // the new marks first, so that the limit drops old ones: marks of unknown keys must not grow the document
  const merged = new Map(Object.entries(marks));
  for (const [key, mark] of Object.entries(seen ?? {})) {
    if (merged.size >= MAX_MARKS) break;
    if (!merged.has(key)) merged.set(key, mark);
  }
  return { ...(baseline ? { baseline } : {}), seen: Object.fromEntries(merged), seenAt: at };
}
