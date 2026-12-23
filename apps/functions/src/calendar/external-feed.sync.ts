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
 * - The feed address may carry a private token: only its hostname is ever logged (§6.3).
 */
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';

import { CalEventCollection, CalEventModel, type CalendarModel } from '@okr/shared-models';
import { zurichStoreDate, zurichStoreDateTime } from '@okr/shared-util-core';
import { getCaleventIndex } from '@okr/calendar-calevent-util';

import { brandOf, NO_TENANT_LINKS, notifyPersons, tenantLinks } from './deliver';
import { escapeHtml, layout } from './mail';
import { ExternalDraft } from './external-feed.logic';
import { fetchFeed, FeedError, FeedFetchError } from './external-feed.fetch';
import { IsolatedParseResult, parseFeedIsolated } from './external-feed.isolated';
import { computeWindow } from './feed.util';

/** Transloco key prefix of `CalendarModel.sourceError`; the texts live in the calevent feature scope (Task 8). */
export const SOURCE_ERROR_PREFIX = '@calendar/calevent/feature.external.error.';
/** E8: window of imported occurrences. */
export const WINDOW_MONTHS_BACK = 12;
export const WINDOW_MONTHS_FORWARD = 24;
/** E8: after this long of uninterrupted failures the calendar shows «Fehler» and the people responsible hear of it. */
export const FAILING_NOTIFY_MS = 7 * 24 * 60 * 60 * 1000;
/** Firestore allows 500 writes per batch; stay well below. */
export const WRITE_BATCH_SIZE = 400;
/** Pause between two calendars of the nightly run (E1: «nacheinander mit Pause»). */
export const CALENDAR_PAUSE_MS = 1000;
/**
 * Budget of the nightly run in the shared 03:15 slot: no new calendar starts after it. One calendar takes at
 * most ~20 s fetch + 15 s parse + writes, so the job ends within ~3 min. Calendars synced longest ago go
 * first, so what is left over is first in line the next night.
 */
export const NIGHTLY_SYNC_BUDGET_MS = 120_000;
/** In-app page the failure notice opens. */
export const CALENDAR_NOTICE_URL = '/calevent/all/c-calevents';

const NOTICE_TITLE = 'Kalender-Abo funktioniert nicht mehr';
const noticeBody = (name: string): string =>
  `Der Kalender «${name}» konnte seit 7 Tagen nicht aktualisiert werden. Die bisherigen Termine bleiben stehen. Prüfe bitte die Adresse des Kalenders.`;

export interface StoredExternal { okey: string; contentHash: string; isArchived: boolean; startDate: string }

export type SyncCalendar = Pick<CalendarModel, 'okey' | 'tenants' | 'isArchived' | 'name' | 'owner' | 'sourceUrl' | 'sourceState' | 'sourceFailingSince'>;

export interface SyncResult { written: number; archived: number; skipped: number; error?: FeedError; truncated?: boolean }

export interface CalendarSyncDeps {
  readCalendar(calendarKey: string): Promise<SyncCalendar | undefined>;
  fetchFeed(url: string): Promise<string>;
  parse(ics: string, window: { from: string; to: string }, calendarKey: string): Promise<IsolatedParseResult>;
  /** Imported calevents of the calendar (`externalUid != ''`), archived ones included. */
  loadStored(calendarKey: string): Promise<StoredExternal[]>;
  writeEvents(upserts: { okey: string; data: Record<string, unknown> }[], archives: string[]): Promise<void>;
  patchCalendar(calendarKey: string, patch: Partial<CalendarModel>): Promise<void>;
  /** Push + mail to the people responsible; must not throw. */
  notifyFailure(cal: SyncCalendar): Promise<void>;
  /** Keys of non-archived calendars with a `sourceUrl`, longest unsynced first. */
  listSubscribedCalendars(): Promise<string[]>;
  sleep(ms: number): Promise<void>;
  nowMs?(): number;
}

/* ------------------------------------------------------------------------------------------------ pure */

/**
 * What to write: drafts that are new, changed (content hash) or back after an archive; stored events in the
 * window that the feed no longer has. Events outside the window stay as they are (the past does not vanish).
 * `allowArchive: false` (incomplete parse) archives nothing.
 */
export function planFeedWrites(
  stored: StoredExternal[],
  drafts: ExternalDraft[],
  window: { from: string; to: string },
  options: { allowArchive?: boolean } = {},
): { upserts: ExternalDraft[]; archives: string[] } {
  const byKey = new Map(stored.map((s) => [s.okey, s]));
  const upserts = drafts.filter((d) => {
    const s = byKey.get(d.okey);
    return !s || s.isArchived || s.contentHash !== d.contentHash;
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
  cal: Pick<CalendarModel, 'sourceState' | 'sourceFailingSince'>,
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
  if (cal.sourceState === 'error') return { patch: { sourceError }, notify: false };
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
  try {
    const ics = await deps.fetchFeed(cal.sourceUrl);
    try {
      parsed = await deps.parse(ics, window, calendarKey);
    } catch {
      error = 'not-a-calendar';
    }
  } catch (err) {
    error = err instanceof FeedFetchError ? err.code : 'http-error';
  }
  if (parsed?.timedOut) error = 'timeout';

  let written = 0;
  let archived = 0;
  const skipped = parsed?.skipped ?? 0;
  if (parsed && !parsed.timedOut) {
    const stored = await deps.loadStored(calendarKey);
    const complete = !parsed.truncated && !parsed.timedOut;
    const plan = planFeedWrites(stored, parsed.drafts, window, { allowArchive: complete });
    if (plan.upserts.length + plan.archives.length > 0) {
      await deps.writeEvents(plan.upserts.map((d) => ({ okey: d.okey, data: buildExternalCalevent(d, calendarKey, cal.tenants) })), plan.archives);
    }
    written = plan.upserts.length;
    archived = plan.archives.length;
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
  const keys = await d.listSubscribedCalendars();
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
      logger.warn('externalCalendarSync: calendar failed', { calendarKey: key, error: err instanceof Error ? err.name : 'unknown' });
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
        sourceFailingSince: typeof d['sourceFailingSince'] === 'string' ? d['sourceFailingSince'] : '',
      };
    },
    fetchFeed: (url) => fetchFeed(url),
    parse: (ics, window, calendarKey) => parseFeedIsolated(ics, window, calendarKey),
    loadStored: async (calendarKey) => {
      // array-contains only (no composite index); imported events are picked in memory
      const snap = await db.collection(CalEventCollection).where('calendars', 'array-contains', calendarKey)
        .select('externalUid', 'contentHash', 'isArchived', 'startDate').get();
      return snap.docs
        .filter((d) => typeof d.get('externalUid') === 'string' && d.get('externalUid') !== '')
        .map((d) => ({
          okey: d.id,
          contentHash: String(d.get('contentHash') ?? ''),
          isArchived: d.get('isArchived') === true,
          startDate: String(d.get('startDate') ?? ''),
        }));
    },
    writeEvents: async (upserts, archives) => {
      const ops: ((b: FirebaseFirestore.WriteBatch) => void)[] = [
        ...upserts.map((u) => (b: FirebaseFirestore.WriteBatch) => { b.set(db.collection(CalEventCollection).doc(u.okey), u.data); }),
        ...archives.map((k) => (b: FirebaseFirestore.WriteBatch) => { b.update(db.collection(CalEventCollection).doc(k), { isArchived: true }); }),
      ];
      for (let i = 0; i < ops.length; i += WRITE_BATCH_SIZE) {
        const batch = db.batch();
        for (const op of ops.slice(i, i + WRITE_BATCH_SIZE)) op(batch);
        await batch.commit();
      }
    },
    patchCalendar: async (calendarKey, patch) => {
      await db.collection('calendars').doc(calendarKey).update(patch as Record<string, unknown>);
    },
    notifyFailure: (cal) => notifyCalendarFailure(db, cal),
    listSubscribedCalendars: async () => {
      // single-field inequality: no composite index; archived ones are dropped in memory
      const snap = await db.collection('calendars').where('sourceUrl', '>', '').select('isArchived', 'sourceSyncedAt').get();
      return snap.docs
        .filter((d) => d.get('isArchived') !== true)
        .sort((a, b) => String(a.get('sourceSyncedAt') ?? '').localeCompare(String(b.get('sourceSyncedAt') ?? '')))
        .map((d) => d.id);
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
      if (group && ((group['tenants'] ?? []) as string[]).includes(tenantId)) {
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
        push: { type: 'calendar', tenantId, title: NOTICE_TITLE, body, url: CALENDAR_NOTICE_URL, channelId: `calendar-source:${cal.okey}` },
        email: () => ({ subject: NOTICE_TITLE, html }),
        ruleKey: `calendar-source:${cal.okey}`,
        context: 'externalCalendarSync',
      });
    } catch (err) {
      logger.warn('externalCalendarSync: failure notice not sent', { calendarKey: cal.okey, error: err instanceof Error ? err.name : 'unknown' });
    }
  }
}
