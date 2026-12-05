import { UhuHelperModel, UhuLibraryEntryModel, UhuRatingModel, UhuReportTarget, UhuRequestModel } from '@okr/shared-models';

/**
 * The moderation page (spec 1.188 §16, Q5): reports, review queue and, for the operator, the moderators. A route of the
 * core `aoc` block, so it exists where UHU is off; the former `/aoc/uhu-moderation` redirects here, and the AOC hub «Betrieb» card points here.
 */
export const UHU_MODERATION_URL = '/private/uhu/moderation';

/** What the moderator sees of a reported profile, request, rating or library entry (spec 1.188 §16, final review item 5). */
export interface UhuReportTargetView {
  /** false when the target is gone or cannot be read */
  found: boolean;
  /** profile: display name; request/entry: title; rating: its month as `mm.yyyy` */
  title: string;
  /** profile: intro; request: description; entry: summary; rating: text */
  text: string;
  /** rating only, else 0 */
  stars: number;
  /** already archived (hidden) */
  isHidden: boolean;
}

export type UhuReportTargetDoc = UhuHelperModel | UhuRequestModel | UhuRatingModel | UhuLibraryEntryModel;

export function describeReportTarget(target: UhuReportTarget, doc: UhuReportTargetDoc | undefined): UhuReportTargetView {
  if (!doc) return { found: false, title: '', text: '', stars: 0, isHidden: false };
  const isHidden = doc.isArchived === true;
  switch (target) {
    case 'helper': {
      const h = doc as UhuHelperModel;
      return { found: true, title: h.displayName ?? '', text: h.intro ?? '', stars: 0, isHidden };
    }
    case 'request': {
      const r = doc as UhuRequestModel;
      return { found: true, title: r.title ?? '', text: r.description ?? '', stars: 0, isHidden };
    }
    case 'entry': {
      const e = doc as UhuLibraryEntryModel;
      return { found: true, title: e.title ?? '', text: e.summary ?? '', stars: 0, isHidden: isHidden || e.state === 'hidden' };
    }
    default: {
      const r = doc as UhuRatingModel;
      return { found: true, title: monthLabel(r.month ?? ''), text: r.text ?? '', stars: r.stars ?? 0, isHidden };
    }
  }
}

/** 'yyyy-mm' -> 'mm.yyyy' */
export function monthLabel(month: string): string {
  const [year, mm] = month.split('-');
  return year && mm ? `${mm}.${year}` : month;
}

/** The person of a helper profile key: `<personKey>` (1LS) or `<tenantId>.<personKey>` (2LS). */
export function uhuHelperKeyPersonKey(helperKey: string): string {
  const dot = helperKey.lastIndexOf('.');
  return dot < 0 ? helperKey : helperKey.slice(dot + 1);
}

/**
 * The persons a reported target is about, as far as the target document itself tells (spec 1.188, ruling R6:
 * nobody moderates a report about themselves, except the operator). Helper: its person; request: helper and
 * requester; entry: its author; rating: the rated helper. A rating of a library entry names only `entryKey`, so
 * its author has to be read from the entry (`moderateUhu` does that).
 */
export function uhuReportTargetPersonKeys(target: UhuReportTarget, doc: Partial<UhuReportTargetDoc> | undefined): string[] {
  if (!doc) return [];
  let keys: (string | undefined)[];
  switch (target) {
    case 'helper': keys = [(doc as Partial<UhuHelperModel>).personKey]; break;
    case 'request': keys = [(doc as Partial<UhuRequestModel>).helperPersonKey, (doc as Partial<UhuRequestModel>).requesterPersonKey]; break;
    case 'entry': keys = [(doc as Partial<UhuLibraryEntryModel>).authorPersonKey]; break;
    default: {
      const helperKey = (doc as Partial<UhuRatingModel>).helperKey;
      keys = [helperKey ? uhuHelperKeyPersonKey(helperKey) : ''];
    }
  }
  return keys.filter((k): k is string => typeof k === 'string' && k !== '');
}
