import { zurichStoreDate } from '@okr/shared-util-core';

/** One stored version of a drawing, as far as the thinning decision needs it. */
export interface DrawingVersionInfo {
  key: string;
  /** ISO timestamp. */
  createdAt: string;
  objectCount: number;
  svgSize: number;
  /** Someone restored from this version (it was current again at some point). */
  restoredFrom: boolean;
}

/** Versions within this many Zurich days of `now` keep their last version per day. */
export const VERSION_DAILY_DAYS = 30;
/** Object count differs by at least this fraction vs the last kept version: «bigger change». */
export const BIG_CHANGE_RATIO = 0.2;
/** Object count differs by at least this many objects vs the last kept version: «bigger change». */
export const BIG_CHANGE_OBJECTS = 10;
/** SVG size differs by at least this fraction vs the last kept version: «bigger change». */
export const BIG_SVG_RATIO = 0.25;

const MS_PER_DAY = 86_400_000;

/** Zurich-local calendar day (yyyyMMdd) via the shared helper. */
function zurichDay(d: Date): string {
  return zurichStoreDate(d);
}

function dayNumber(storeDate: string): number {
  return Math.floor(Date.UTC(+storeDate.slice(0, 4), +storeDate.slice(4, 6) - 1, +storeDate.slice(6, 8)) / MS_PER_DAY);
}

/** ISO week key `yyyy-Www` of a Zurich-local yyyyMMdd date. */
function isoWeekKey(storeDate: string): string {
  const dn = dayNumber(storeDate);
  const weekday = (((dn + 3) % 7) + 7) % 7; // 0 = Monday (1970-01-01 was a Thursday)
  const thursday = dn - weekday + 3;
  const year = new Date(thursday * MS_PER_DAY).getUTCFullYear();
  const week = Math.floor((thursday - dayNumber(`${year}0101`)) / 7) + 1;
  return `${year}-W${String(week).padStart(2, '0')}`;
}

function isBigChange(candidate: DrawingVersionInfo, base: DrawingVersionInfo): boolean {
  const dObj = Math.abs(candidate.objectCount - base.objectCount);
  if (dObj >= BIG_CHANGE_OBJECTS) return true;
  if (base.objectCount > 0 && dObj / base.objectCount >= BIG_CHANGE_RATIO) return true;
  const dSvg = Math.abs(candidate.svgSize - base.svgSize);
  return base.svgSize > 0 && dSvg / base.svgSize >= BIG_SVG_RATIO;
}

/**
 * Decides which versions of a drawing survive the weekly cleanup. Keeps the union of: the current
 * (newest) version; the last version of each Zurich day within VERSION_DAILY_DAYS; the last version of
 * each ISO week for older ones (also beyond a year, never coarser); versions restored from; and any
 * version that is a «bigger change» vs the last kept version before it (walk oldest to newest).
 * The input order does not matter; an empty list yields an empty set.
 */
export function selectVersionsToKeep(versions: DrawingVersionInfo[], now: Date): Set<string> {
  const keep = new Set<string>();
  if (versions.length === 0) return keep;

  const newestFirst = [...versions].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.key.localeCompare(b.key));
  const today = dayNumber(zurichDay(now));

  const base = new Set<number>(); // indices into newestFirst
  base.add(0);
  const seenBuckets = new Set<string>();
  newestFirst.forEach((ver, i) => {
    if (ver.restoredFrom) base.add(i);
    const day = zurichDay(new Date(ver.createdAt));
    const withinDaily = today - dayNumber(day) <= VERSION_DAILY_DAYS;
    const bucket = withinDaily ? `d${day}` : `w${isoWeekKey(day)}`;
    if (!seenBuckets.has(bucket)) {
      seenBuckets.add(bucket); // newest first: first seen is the last of the bucket
      base.add(i);
    }
  });

  let lastKept: DrawingVersionInfo | undefined;
  for (let i = newestFirst.length - 1; i >= 0; i--) {
    const ver = newestFirst[i];
    if (base.has(i) || (lastKept !== undefined && isBigChange(ver, lastKept))) {
      keep.add(ver.key);
      lastKept = ver;
    }
  }
  return keep;
}
