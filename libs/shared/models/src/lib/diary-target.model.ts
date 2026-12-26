/**
 * Kinds of information an app can send into a diary (spec 1.77 §4). Declared up front so that
 * stored targets stay valid when a later phase starts offering a source; which ones an app
 * actually offers is decided by `offeredDiarySources` in `@okr/content-diary-util`.
 */
export const DIARY_SOURCES = ['taskDone', 'jasstafel', 'tripDone', 'albumImage', 'tracker'] as const;
export type DiarySource = typeof DIARY_SOURCES[number];

/**
 * One diary as `resolveDiaryTargets` sees it: which sources it receives and in which period, built from a pull and
 * its consent (`pullToTarget`). Never stored. `from`/`to` are StoreDates, inclusive; '' is an open bound.
 */
export interface DiaryTarget {
  tenantId: string;
  sources: DiarySource[];
  from: string;
  to: string;
}

/** A diary app's collection of pull settings, one document per diary owner (spec 1.77 §12.3). */
export const DiarySourcesCollection = 'diarySources';

/** What one diary collects from one source app. */
export interface DiaryPull {
  tenantId: string;
  sources: DiarySource[];
}

/**
 * What the diary fills in by itself (spec 1.245). Clock times are 'HH:mm' in `timezone`, the IANA zone of the owner's
 * phone, which the app keeps up to date when it is opened.
 */
export interface DiaryAutomation {
  /** open an entry for the day at `entryTime` (server job) */
  createEntry: boolean;
  entryTime: string;
  /** add the place nearest to the phone's position, once from `morningTime` and once from `eveningTime` */
  addLocation: boolean;
  morningTime: string;
  eveningTime: string;
  timezone: string;
}

/**
 * The pull settings of one diary owner, in the Tagebuch-App. Document id = the owner's uid. Owner-only by the rules:
 * never a field on the `users` doc, which a tenant admin may edit (spec 1.77 §12.2, D-R1). `from`/`to` are StoreDates,
 * inclusive; '' is an open bound.
 */
export interface DiarySourceModel {
  okey: string;
  tenants: string[];
  authorKey: string;
  from: string;
  to: string;
  pulls: DiaryPull[];
  /** missing on docs from before spec 1.245 and until the owner opens «Automatische Einträge» */
  automation?: DiaryAutomation;
}

/**
 * What a user allowed one diary to collect from this app. Written only by the callable `setDiaryConsent` (D-R10).
 * `uid` is the diary's owner, not just the tenant: an admin of the diary app who replaces the person's account there
 * gets no consent with it (spec 1.77 §12.2, D-R11).
 */
export interface DiaryConsent {
  tenantId: string;
  uid: string;
  sources: DiarySource[];
}

/**
 * The diary tenants that receive `source` for an item dated `date` (StoreDate) — spec 1.77 §6.1.
 * A target matches when it ticks `source` and `from <= date <= to`; an empty bound is open. Bounds are inclusive.
 * Order follows the stored targets; a tenant appears once.
 */
export function resolveDiaryTargets(
  targets: DiaryTarget[] | undefined,
  source: DiarySource,
  date: string,
): string[] {
  const out: string[] = [];
  for (const target of targets ?? []) {
    if (!target.tenantId || !(target.sources ?? []).includes(source)) continue;
    const from = target.from ?? '';
    const to = target.to ?? '';
    if (from && date < from) continue;
    if (to && date > to) continue;
    if (!out.includes(target.tenantId)) out.push(target.tenantId);
  }
  return out;
}
