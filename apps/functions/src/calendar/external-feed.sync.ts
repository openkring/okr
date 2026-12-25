/**
 * Reconcile of a subscribed external calendar (spec 1.240 §6.1, §6.4, E1/E8): fetch the feed, parse it, write
 * new and changed occurrences as read-only calevents, archive the ones the feed dropped, keep the calendar's
 * source state and tell the people responsible after 7 days of failures.
 *
 * - The pure halves (`planFeedWrites`, `nextSourceState`, `buildExternalCalevent`) carry the rules; Firestore,
 *   network and notifications go through `CalendarSyncDeps`, so the flow is unit-tested with fakes.
 * - Data-loss guard: an incomplete parse (`truncated`, `timedOut`) upserts what it has and archives NOTHING —
 *   a feed cut at 2 000 occurrences or by the time limit must not empty the calendar.
 * - A fetch or parse failure never touches the events (E8: «Termine bleiben stehen»).
 * - The feed address may carry a private token: only its hostname is ever logged (§6.3). The full address lives in the
 *   functions-only `_calendarSources/{calendarKey}` (Ruling 18); `calendar.sourceUrl` holds only `https://<host>/…`.
 */
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';

import { NAME_LENGTH } from '@okr/shared-constants';
import { CalEventCollection, CalEventModel, type CalendarModel } from '@okr/shared-models';
import { zurichStoreDate, zurichStoreDateTime } from '@okr/shared-util-core';
import { getCaleventIndex } from '@okr/calendar-calevent-util';

import { brandOf, NO_TENANT_LINKS, notifyPersons, tenantLinks } from './deliver';
import { escapeHtml, layout } from './mail';
import { ExternalDraft } from './external-feed.logic';
import { errorCodeOf, fetchFeed, FeedError, FeedFetchError } from './external-feed.fetch';
import { IsolatedParseResult, parseFeedIsolated } from './external-feed.isolated';
import { computeWindow } from './feed.util';

/** Transloco key prefix of `CalendarModel.sourceError`; the texts live in the calevent feature scope (Task 8). */
export const SOURCE_ERROR_PREFIX = '@calendar/calevent/feature.external.error.';
/** E8: window of imported occurrences. */
export const WINDOW_MONTHS_BACK = 12;
export const WINDOW_MONTHS_FORWARD = 24;
/** E8: after this long of uninterrupted failures the calendar shows «Fehler» and the people responsible hear of it. */
export const FAILING_NOTIFY_MS = 7 * 24 * 60 * 60 * 1000;
/** Functions-only collection with the full feed address of a subscribed calendar (rules: no client access). */
export const CALENDAR_SOURCES_COLLECTION = '_calendarSources';
export interface CalendarSourceDoc { url: string; tenants: string[] }

/** Firestore allows 500 writes per batch; stay well below. */
export const WRITE_BATCH_SIZE = 400;
/** Firestore caps a commit at 10 MiB; flush at ~4 MiB of approximate serialized size (security S3). */
export const MAX_BATCH_BYTES = 4 * 1024 * 1024;
/** Approximate size of an archive update (path + one field). */
const ARCHIVE_OP_BYTES = 128;
/** At most this many calendars of one tenant per nightly run (security S1). */
export const MAX_CALENDARS_PER_TENANT_RUN = 5;
/** Pause between two calendars of the nightly run (E1: «nacheinander mit Pause»). */
export const CALENDAR_PAUSE_MS = 1000;
/**
 * Budget of the nightly run in the shared 03:15 slot: no new calendar starts after it. One calendar takes at
 * most ~20 s fetch + 15 s parse + writes, so the job ends within ~3 min. Order: `orderSubscribedCalendars`
 * (per tenant healthy and failing interleaved, tenants round-robin), so the budget cuts evenly.
 */
export const NIGHTLY_SYNC_BUDGET_MS = 120_000;
/** In-app page the failure notice opens. */
export const CALENDAR_NOTICE_URL = '/calevent/all/c-calevents';

const NOTICE_TITLE = 'Kalender-Abo funktioniert nicht mehr';
export const noticeBody = (name: string): string =>
  `Der Kalender «${name.slice(0, NAME_LENGTH)}» konnte seit 7 Tagen nicht aktualisiert werden. Die bisherigen Termine bleiben stehen. Prüfe bitte die Adresse des Kalenders.`;

export interface StoredExternal { okey: string; contentHash: string; isArchived: boolean; startDate: string; tenants?: string[] }

export type SyncCalendar = Pick<CalendarModel, 'okey' | 'tenants' | 'isArchived' | 'name' | 'owner' | 'sourceUrl' | 'sourceState' | 'sourceError' | 'sourceFailingSince'>;

/** What the nightly run needs to order the subscribed calendars (`owner` to drop the ones of a gone group). */
export type SubscribedCalendarEntry = Pick<CalendarModel, 'okey' | 'tenants' | 'isArchived' | 'sourceSyncedAt' | 'sourceFailingSince'> & { owner?: string };

export interface SyncResult { written: number; archived: number; skipped: number; error?: FeedError; truncated?: boolean }

export interface CalendarSyncDeps {
  readCalendar(calendarKey: string): Promise<SyncCalendar | undefined>;
  /** The full feed address from `_calendarSources/{calendarKey}`; `undefined` when there is none. */
  readSourceUrl(calendarKey: string): Promise<string | undefined>;
  fetchFeed(url: string): Promise<string>;
  parse(ics: string, window: { from: string; to: string }, calendarKey: string): Promise<IsolatedParseResult>;
  /** Imported calevents of the calendar (`externalUid != ''`), archived ones included. */
  loadStored(calendarKey: string): Promise<StoredExternal[]>;
  writeEvents(upserts: { okey: string; data: Record<string, unknown> }[], archives: string[]): Promise<void>;
  patchCalendar(calendarKey: string, patch: Partial<CalendarModel>): Promise<void>;
  /** Sets only `tenants` on the given calevents (`update`, never a `set`: an archive in between must stay). */
  patchEventTenants(keys: string[], tenants: string[]): Promise<void>;
  /** Push + mail to the people responsible; must not throw. */
  notifyFailure(cal: SyncCalendar): Promise<void>;
  /** Keys of the calendars to sync this run, in order (`orderSubscribedCalendars`). */
  listSubscribedCalendars(now: Date): Promise<string[]>;
  sleep(ms: number): Promise<void>;
  nowMs?(): number;
}

/* ------------------------------------------------------------------------------------------------ pure */

/**
 * What to write: drafts that are new, changed (content hash) or back after an archive, and — with `tenants` — those
 * whose stored `tenants` differ from the calendar's (a tenant was added or detached); stored events in the
 * window that the feed no longer has. Events outside the window stay as they are (the past does not vanish).
 * `allowArchive: false` (incomplete parse) archives nothing.
 */
export function planFeedWrites(
  stored: StoredExternal[],
  drafts: ExternalDraft[],
  window: { from: string; to: string },
  options: { allowArchive?: boolean; tenants?: string[] } = {},
): { upserts: ExternalDraft[]; archives: string[] } {
  const byKey = new Map(stored.map((s) => [s.okey, s]));
  const tenantsKey = options.tenants ? options.tenants.join('\u0000') : undefined;
  const upserts = drafts.filter((d) => {
    const s = byKey.get(d.okey);
    if (!s || s.isArchived || s.contentHash !== d.contentHash) return true;
    return tenantsKey !== undefined && (s.tenants ?? []).join('\u0000') !== tenantsKey;
  });
  if (options.allowArchive === false) return { upserts, archives: [] };
  const present = new Set(drafts.map((d) => d.okey));
  const archives = stored
    .filter((s) => !s.isArchived && !present.has(s.okey) && s.startDate >= window.from && s.startDate <= window.to)
    .map((s) => s.okey);
  return { upserts, archives };
}

/**
 * Source state after one sync (E8). Success clears the error series. A failure starts the series; once it is
 * older than 7 days the calendar turns to 'error' with the i18n key of the code, and `notify` is true exactly
 * on that turn. `nowIso` is an ISO instant; the stored fields are Zurich StoreDateTimes.
 */
export function nextSourceState(
  cal: Pick<CalendarModel, 'sourceState' | 'sourceError' | 'sourceFailingSince'>,
  result: { ok: true } | { ok: false; error: FeedError },
  nowIso: string,
): { patch: Partial<CalendarModel>; notify: boolean } {
  const now = new Date(nowIso);
  const nowStore = zurichStoreDateTime(now);
  if (result.ok) return { patch: { sourceState: 'ok', sourceError: '', sourceFailingSince: '', sourceSyncedAt: nowStore }, notify: false };
  if (!cal.sourceFailingSince) return { patch: { sourceFailingSince: nowStore }, notify: false };
  const threshold = zurichStoreDateTime(new Date(now.getTime() - FAILING_NOTIFY_MS));
  if (cal.sourceFailingSince > threshold) return { patch: {}, notify: false };
  const sourceError = `${SOURCE_ERROR_PREFIX}${result.error}`;
  if (cal.sourceState === 'error') return { patch: cal.sourceError === sourceError ? {} : { sourceError }, notify: false };
  return { patch: { sourceState: 'error', sourceError }, notify: true };
}

/** The full calevent document of a draft (without `okey`), plus the internal `contentHash`. */
export function buildExternalCalevent(draft: ExternalDraft, calendarKey: string, tenants: string[]): Record<string, unknown> {
  const ev = new CalEventModel(tenants[0] ?? '');
  ev.tenants = [...tenants];
  ev.isArchived = false;
  ev.type = 'external';
  ev.calendars = [calendarKey];
  ev.externalUid = draft.externalUid;
  ev.name = draft.name;
  ev.description = draft.description;
  ev.locations = draft.locations;
  ev.url = draft.url;
  ev.startDate = draft.startDate;
  ev.startTime = draft.startTime;
  ev.fullDay = draft.fullDay;
  ev.durationMinutes = draft.durationMinutes;
  ev.endDate = draft.endDate;
  ev.state = draft.state;
  ev.index = getCaleventIndex(ev);
  const doc: Record<string, unknown> = { ...ev, contentHash: draft.contentHash };
  delete doc['okey'];
  for (const [k, v] of Object.entries(doc)) if (v === undefined) delete doc[k];
  return doc;
}

/**
 * Order of the nightly run (Ruling 16, no schema change), per OWNING tenant `tenants[0]` — a padded tenant list
 * charges no foreign tenant's quota (N2):
 * - healthy calendars (empty `sourceFailingSince`), the longest unsynced first;
 * - failing ones sorted by okey and rotated by the day, so each night retries the next ones: the start moves by the
 *   number of failing slots per night, so all of them are retried within ceil(n / slots) nights;
 * - the two lists interleaved (h, f, h, f, …, then the rest), capped at MAX_CALENDARS_PER_TENANT_RUN. Every tenant
 *   with a failing calendar retries at least one each night; one transient failure can never park a calendar.
 * Across tenants the lists are taken round-robin (tenants by id, the first one rotated by the day), so the global
 * budget cuts evenly and no tenant is always last.
 */
export function orderSubscribedCalendars(entries: SubscribedCalendarEntry[], now: Date, perTenant = MAX_CALENDARS_PER_TENANT_RUN): string[] {
  const dayIndex = Math.floor(now.getTime() / 86_400_000);
  const byTenant = new Map<string, SubscribedCalendarEntry[]>();
  for (const e of entries) {
    if (e.isArchived) continue;
    const owner = e.tenants[0] ?? '';
    byTenant.set(owner, [...(byTenant.get(owner) ?? []), e]);
  }
  // the tenant that goes first rotates by the day (X1): one cut off by the budget tonight leads tomorrow
  const tenants = [...byTenant.keys()].sort();
  const lead = tenants.length > 0 ? dayIndex % tenants.length : 0;
  const runLists = [...tenants.slice(lead), ...tenants.slice(0, lead)].map((tenant) => {
    const cals = byTenant.get(tenant) ?? [];
    const healthy = cals.filter((e) => !e.sourceFailingSince).sort((a, b) => (a.sourceSyncedAt ?? '').localeCompare(b.sourceSyncedAt ?? ''));
    const failing = cals.filter((e) => !!e.sourceFailingSince).sort((a, b) => a.okey.localeCompare(b.okey));
    const slots = interleave(healthy.map(() => 'h'), failing.map(() => 'f')).slice(0, perTenant).filter((s) => s === 'f').length;
    const start = failing.length > 0 ? (dayIndex * Math.max(slots, 1)) % failing.length : 0;
    const rotated = [...failing.slice(start), ...failing.slice(0, start)];
    return interleave(healthy, rotated).slice(0, perTenant).map((e) => e.okey);
  });
  const out: string[] = [];
  for (let i = 0; runLists.some((l) => i < l.length); i++) {
    for (const list of runLists) if (i < list.length) out.push(list[i]);
  }
  return out;
}

/** An existing, not archived group of the tenant (M2). An archived group counts as gone (F5d). */
export function isLiveGroupOfTenant(group: Record<string, unknown> | undefined, tenantId: string): group is Record<string, unknown> {
  return !!group && group['isArchived'] !== true && Array.isArray(group['tenants']) && (group['tenants'] as string[]).includes(tenantId);
}

/**
 * The subscriptions the nightly run syncs: a group-owned one only while its group is a live group of the owning
 * tenant `tenants[0]` — the subscription of an archived, deleted or foreign group is not synced (F5d).
 * `groups` maps a group key to its document (`undefined` = missing).
 */
export function withoutGoneGroups<T extends { owner?: string; tenants: string[] }>(entries: T[], groups: Map<string, Record<string, unknown> | undefined>): T[] {
  return entries.filter((e) => {
    const owner = e.owner ?? '';
    if (!owner.startsWith('group.')) return true;
    return isLiveGroupOfTenant(groups.get(owner.slice('group.'.length)), e.tenants[0] ?? '');
  });
}

/** a0, b0, a1, b1, …, then the rest of the longer list. */
function interleave<T>(a: T[], b: T[]): T[] {
  const out: T[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (i < a.length) out.push(a[i]);
    if (i < b.length) out.push(b[i]);
  }
  return out;
}

/** Splits writes into batches of at most `maxOps` operations and about `maxBytes` (an oversized item goes alone). */
export function chunkWrites<T>(items: T[], sizeOf: (item: T) => number, maxOps = WRITE_BATCH_SIZE, maxBytes = MAX_BATCH_BYTES): T[][] {
  const chunks: T[][] = [];
  let current: T[] = [];
  let bytes = 0;
  for (const item of items) {
    const size = sizeOf(item);
    if (current.length > 0 && (current.length >= maxOps || bytes + size > maxBytes)) {
      chunks.push(current);
      current = [];
      bytes = 0;
    }
    current.push(item);
    bytes += size;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/** Hostname of the feed address — the only part of it that may be logged. */
function hostOf(url: string): string {
  try {
    return new URL(url.replace(/^webcal:/i, 'https:')).hostname;
  } catch {
    return '';
  }
}

/* ------------------------------------------------------------------------------------------------ flow */

/** One calendar: fetch, parse, reconcile, source state. Firestore errors propagate; feed errors are a result. */
export async function syncExternalCalendar(db: Firestore, calendarKey: string, now: Date, deps: CalendarSyncDeps = firestoreSyncDeps(db)): Promise<SyncResult> {
  return syncWith(calendarKey, now, deps);
}

async function syncWith(calendarKey: string, now: Date, deps: CalendarSyncDeps): Promise<SyncResult> {
  const cal = await deps.readCalendar(calendarKey);
  if (!cal || cal.isArchived || !cal.sourceUrl) return { written: 0, archived: 0, skipped: 0 };
  const host = hostOf(cal.sourceUrl);
  const window = computeWindow(zurichStoreDate(now), WINDOW_MONTHS_BACK, WINDOW_MONTHS_FORWARD);

  let parsed: IsolatedParseResult | undefined;
  let error: FeedError | undefined;
  // never falls back to calendar.sourceUrl: that is only the display form
  const sourceUrl = await deps.readSourceUrl(calendarKey);
  if (!sourceUrl) {
    error = 'invalid-url';
  } else {
    try {
      const ics = await deps.fetchFeed(sourceUrl);
      try {
        parsed = await deps.parse(ics, window, calendarKey);
      } catch {
        error = 'not-a-calendar';
      }
    } catch (err) {
      error = err instanceof FeedFetchError ? err.code : 'http-error';
    }
  }
  if (parsed?.timedOut) error = 'timeout';

  let written = 0;
  let archived = 0;
  const skipped = parsed?.skipped ?? 0;
  if (parsed && !parsed.timedOut) {
    try {
      const stored = await deps.loadStored(calendarKey);
      // unsubscribed while the feed loaded (M3): write nothing, not even the source state
      const fresh = await deps.readCalendar(calendarKey);
      if (!fresh || fresh.isArchived) {
        logger.info('externalCalendarSync: calendar archived during the sync, nothing written', { calendarKey, host });
        return { written: 0, archived: 0, skipped };
      }
      // the tenants of the fresh read (F5e): a tenant added or detached meanwhile reaches every imported event
      const plan = planFeedWrites(stored, parsed.drafts, window, { allowArchive: !parsed.truncated, tenants: fresh.tenants });
      if (plan.upserts.length + plan.archives.length > 0) {
        await deps.writeEvents(plan.upserts.map((d) => ({ okey: d.okey, data: buildExternalCalevent(d, calendarKey, fresh.tenants) })), plan.archives);
      }
      // unsubscribed while the events were written (F5a): the unsubscribe may have archived them before our
      // upserts revived them — archive the upserts again and leave the source state alone
      if (plan.upserts.length > 0) {
        const after = await deps.readCalendar(calendarKey);
        if (!after || after.isArchived) {
          await deps.writeEvents([], plan.upserts.map((d) => d.okey));
          logger.info('externalCalendarSync: calendar archived while writing, upserts archived again', { calendarKey, host });
          return { written: 0, archived: 0, skipped };
        }
        // a tenant detached or added while the events were written (F6): one bounded pass sets the tenants of this
        // read on the upserts — a tenants-only update, never a set, so an archive landing in between stays (F7);
        // no loop, a later change is caught by the next sync (planFeedWrites, F5e)
        if (after.tenants.join('\u0000') !== fresh.tenants.join('\u0000')) {
          await deps.patchEventTenants(plan.upserts.map((d) => d.okey), after.tenants);
          logger.info('externalCalendarSync: tenants changed while writing, upserts corrected', { calendarKey, host });
        }
      }
      written = plan.upserts.length;
      archived = plan.archives.length;
    } catch (err) {
      // a persistent write failure must reach the 7-day rule like a feed failure (security S1)
      error = 'http-error';
      logger.warn('externalCalendarSync: writing the events failed', { calendarKey, host, code: errorCodeOf(err) });
    }
  }

  const state = nextSourceState(cal, error ? { ok: false, error } : { ok: true }, now.toISOString());
  if (Object.keys(state.patch).length > 0) await deps.patchCalendar(calendarKey, state.patch);
  if (state.notify) await deps.notifyFailure(cal);

  logger.info('externalCalendarSync', { calendarKey, host, written, archived, skipped, truncated: parsed?.truncated ?? false, error: error ?? '' });
  return error ? { written, archived, skipped, error } : { written, archived, skipped, truncated: parsed?.truncated ?? false };
}

/** Nightly: every subscribed calendar in turn, with a pause; one failure never stops the loop. */
export async function runExternalCalendarSync(now: Date, deps?: CalendarSyncDeps): Promise<{ calendars: number; failed: number }> {
  const d = deps ?? firestoreSyncDeps(getFirestore());
  const clock = d.nowMs ?? Date.now;
  const start = clock();
  const keys = await d.listSubscribedCalendars(now);
  let calendars = 0;
  let failed = 0;
  for (const key of keys) {
    if (clock() - start > NIGHTLY_SYNC_BUDGET_MS) {
      logger.warn('externalCalendarSync: budget used up, the rest waits for the next night', { left: keys.length - calendars });
      break;
    }
    if (calendars > 0) await d.sleep(CALENDAR_PAUSE_MS);
    calendars += 1;
    try {
      const r = await syncWith(key, now, d);
      if (r.error) failed += 1;
    } catch (err) {
      failed += 1;
      logger.warn('externalCalendarSync: calendar failed', { calendarKey: key, error: errorCodeOf(err) });
    }
  }
  logger.info('externalCalendarSync: done', { calendars, failed });
  return { calendars, failed };
}

/* ------------------------------------------------------------------------------------------------ deps */

export function firestoreSyncDeps(db: Firestore): CalendarSyncDeps {
  return {
    readCalendar: async (calendarKey) => {
      const snap = await db.collection('calendars').doc(calendarKey).get();
      const d = snap.data();
      if (!d) return undefined;
      return {
        okey: snap.id,
        tenants: Array.isArray(d['tenants']) ? (d['tenants'] as string[]) : [],
        isArchived: d['isArchived'] === true,
        name: typeof d['name'] === 'string' ? d['name'] : '',
        owner: typeof d['owner'] === 'string' ? d['owner'] : '',
        sourceUrl: typeof d['sourceUrl'] === 'string' ? d['sourceUrl'] : '',
        sourceState: d['sourceState'] === 'ok' || d['sourceState'] === 'error' ? d['sourceState'] : '',
        sourceError: typeof d['sourceError'] === 'string' ? d['sourceError'] : '',
        sourceFailingSince: typeof d['sourceFailingSince'] === 'string' ? d['sourceFailingSince'] : '',
      };
    },
    readSourceUrl: async (calendarKey) => {
      const url = (await db.collection(CALENDAR_SOURCES_COLLECTION).doc(calendarKey).get()).get('url');
      return typeof url === 'string' && url !== '' ? url : undefined;
    },
    fetchFeed: (url) => fetchFeed(url),
    parse: (ics, window, calendarKey) => parseFeedIsolated(ics, window, calendarKey),
    loadStored: async (calendarKey) => {
      // array-contains only (no composite index); imported events are picked in memory
      const snap = await db.collection(CalEventCollection).where('calendars', 'array-contains', calendarKey)
        .select('externalUid', 'contentHash', 'isArchived', 'startDate', 'tenants').get();
      return snap.docs
        .filter((d) => typeof d.get('externalUid') === 'string' && d.get('externalUid') !== '')
        .map((d) => ({
          okey: d.id,
          contentHash: String(d.get('contentHash') ?? ''),
          isArchived: d.get('isArchived') === true,
          startDate: String(d.get('startDate') ?? ''),
          tenants: Array.isArray(d.get('tenants')) ? (d.get('tenants') as string[]) : [],
        }));
    },
    writeEvents: async (upserts, archives) => {
      type Op = { bytes: number; apply: (b: FirebaseFirestore.WriteBatch) => void };
      const ops: Op[] = [
        ...upserts.map((u): Op => ({
          bytes: JSON.stringify(u.data).length + u.okey.length,
          apply: (b) => { b.set(db.collection(CalEventCollection).doc(u.okey), u.data); },
        })),
        ...archives.map((k): Op => ({
          bytes: ARCHIVE_OP_BYTES,
          apply: (b) => { b.update(db.collection(CalEventCollection).doc(k), { isArchived: true }); },
        })),
      ];
      for (const chunk of chunkWrites(ops, (op) => op.bytes)) {
        const batch = db.batch();
        for (const op of chunk) op.apply(batch);
        await batch.commit();
      }
    },
    patchEventTenants: async (keys, tenants) => {
      for (const chunk of chunkWrites(keys, () => ARCHIVE_OP_BYTES)) {
        const batch = db.batch();
        for (const k of chunk) batch.update(db.collection(CalEventCollection).doc(k), { tenants: [...tenants] });
        await batch.commit();
      }
    },
    patchCalendar: async (calendarKey, patch) => {
      await db.collection('calendars').doc(calendarKey).update(patch as Record<string, unknown>);
    },
    notifyFailure: (cal) => notifyCalendarFailure(db, cal),
    listSubscribedCalendars: async (now) => {
      // single-field inequality: no composite index; archived ones are dropped in memory
      const snap = await db.collection('calendars').where('sourceUrl', '>', '')
        .select('tenants', 'isArchived', 'owner', 'sourceSyncedAt', 'sourceFailingSince').get();
      const entries: SubscribedCalendarEntry[] = snap.docs.map((d) => ({
        okey: d.id,
        tenants: Array.isArray(d.get('tenants')) ? (d.get('tenants') as string[]) : [],
        isArchived: d.get('isArchived') === true,
        owner: typeof d.get('owner') === 'string' ? (d.get('owner') as string) : '',
        sourceSyncedAt: String(d.get('sourceSyncedAt') ?? ''),
        sourceFailingSince: String(d.get('sourceFailingSince') ?? ''),
      }));
      // the owning groups of the live group subscriptions, in one read (F5d)
      const groupKeys = [...new Set(entries.filter((e) => !e.isArchived && (e.owner ?? '').startsWith('group.'))
        .map((e) => (e.owner ?? '').slice('group.'.length)).filter((k) => k !== '' && !k.includes('/')))];
      const groups = new Map<string, Record<string, unknown> | undefined>();
      if (groupKeys.length > 0) {
        const snaps = await db.getAll(...groupKeys.map((k) => db.collection('groups').doc(k)));
        snaps.forEach((g) => groups.set(g.id, g.data()));
      }
      return orderSubscribedCalendars(withoutGoneGroups(entries, groups), now);
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

/** Group admins of a `group.<key>` owner in the tenant, else the tenant's admins (`users.roles.admin`). */
export async function failureRecipients(db: Firestore, cal: SyncCalendar, tenantId: string): Promise<string[]> {
  if (cal.owner.startsWith('group.')) {
    const groupKey = cal.owner.slice('group.'.length);
    if (groupKey && !groupKey.includes('/')) {
      const group = (await db.collection('groups').doc(groupKey).get()).data();
      // an archived group counts as missing (F5d): the tenant admins hear of it instead
      if (isLiveGroupOfTenant(group, tenantId)) {
        const admins = ((group['admins'] ?? []) as { key?: string }[]).map((a) => a?.key ?? '').filter(Boolean);
        if (admins.length > 0) return admins;
      }
    }
  }
  // read in memory rather than querying roles.admin: that would need a (tenants, roles.admin) composite index
  const users = await db.collection('users').where('tenants', 'array-contains', tenantId).select('roles', 'personKey').get();
  return users.docs
    .filter((u) => u.get('roles.admin') === true)
    .map((u) => String(u.get('personKey') ?? ''))
    .filter(Boolean);
}

async function notifyCalendarFailure(db: Firestore, cal: SyncCalendar): Promise<void> {
  for (const tenantId of cal.tenants) {
    try {
      const personKeys = await failureRecipients(db, cal, tenantId);
      if (personKeys.length === 0) continue;
      const links = await tenantLinks(tenantId).catch(() => NO_TENANT_LINKS);
      const body = noticeBody(cal.name);
      const html = layout(brandOf(links), `<h2 style="margin:0 0 12px;">${escapeHtml(NOTICE_TITLE)}</h2><p>${escapeHtml(body)}</p>`
        + (links.appUrl ? `<p><a href="${escapeHtml(links.appUrl + CALENDAR_NOTICE_URL)}">Kalender öffnen</a></p>` : ''));
      await notifyPersons({
        personKeys,
        tenantId,
        push: { source: 'event', type: 'calendar', tenantId, title: NOTICE_TITLE, body, url: CALENDAR_NOTICE_URL, channelId: `calendar-source:${cal.okey}` },
        email: () => ({ subject: NOTICE_TITLE, html }),
        ruleKey: `calendar-source:${cal.okey}`,
        context: 'externalCalendarSync',
      });
    } catch (err) {
      logger.warn('externalCalendarSync: failure notice not sent', { calendarKey: cal.okey, error: errorCodeOf(err) });
    }
  }
}
