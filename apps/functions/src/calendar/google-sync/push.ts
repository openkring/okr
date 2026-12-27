// apps/functions/src/calendar/google-sync/push.ts
//
// The push engine of the calendar sync (spec 1.244): brings the app-created Google calendar of one
// member in line with their view. One way; only what differs from the stored hashes is written, and
// each hash is saved right after its write, so an interrupted run resumes where it stopped.
//
// The callers bind CALSYNC_SECRETS.

import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { CalEventCollection, CalEventModel, CommentCollection, CommentModel } from '@okr/shared-models';
import { zurichStoreDate, zurichStoreDateTime } from '@okr/shared-util-core';

import { appBaseUrl } from '../../alias/tenant-domains';
import * as gdrive from '../../external-doc/gdrive-client';
import { gdriveClientId, gdriveClientSecret } from '../../external-doc/secrets';
import { openToken } from '../../external-doc/token-crypto';
import { appNameFor } from '../../srv/push';
import { NotifyRequest, brandOf, notifyPersons, tenantLinks } from '../deliver';
import { layout } from '../mail';
import { caleventKeyFromParent } from '../recipients';
import * as gcal from './gcal-client';
import { contentHash, googleEventId, toGcalEvent } from './map.logic';
import { calsyncTokenKey } from './secrets';
import { loadSyncContext, loadViewEvents } from './select';
import { SyncContext, isEventInView } from './select.logic';
import * as store from './store';

const ERROR_KEY = '@calendar/calevent.sync.error.failed';

export interface PushDeps {
  now(): number;
  sleep(ms: number): Promise<void>;
  secrets(): { clientId: string; clientSecret: string; tokenKey: string };
  google: {
    refreshAccess(refreshToken: string, clientId: string, clientSecret: string): Promise<string>;
    createCalendar(token: string, summary: string): Promise<string>;
    getCalendar(token: string, calendarId: string): Promise<boolean>;
    insertEvent: typeof gcal.insertEvent;
    patchEvent: typeof gcal.patchEvent;
    deleteEvent: typeof gcal.deleteEvent;
  };
  /** Origin of the tenant's app. Throws when it cannot be told: an '' would change every hash. */
  appUrl(tenantId: string): Promise<string>;
  notify(req: NotifyRequest): Promise<unknown>;
}

export const realPushDeps: PushDeps = {
  now: () => Date.now(),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  secrets: () => ({ clientId: gdriveClientId.value(), clientSecret: gdriveClientSecret.value(), tokenKey: calsyncTokenKey.value() }),
  google: {
    refreshAccess: (refreshToken, clientId, clientSecret) => gdrive.refreshAccess(refreshToken, clientId, clientSecret),
    createCalendar: (token, summary) => gcal.createCalendar(token, summary),
    getCalendar: (token, calendarId) => gcal.getCalendar(token, calendarId),
    insertEvent: (token, calendarId, ev) => gcal.insertEvent(token, calendarId, ev),
    patchEvent: (token, calendarId, ev) => gcal.patchEvent(token, calendarId, ev),
    deleteEvent: (token, calendarId, eventId) => gcal.deleteEvent(token, calendarId, eventId),
  },
  appUrl: tenantId => appBaseUrl(tenantId),
  notify: req => notifyPersons(req),
};

/** The calendar disappeared while writing to it. */
class CalendarGoneError extends Error {}
/** The member disconnected, or the sync was deleted, while the run was under way. */
class SyncGoneError extends Error {}

/** The events in a member's view; a job passes one that shares the tenant's load between members. */
type LoadEvents = ((ctx: SyncContext) => Promise<CalEventModel[]>) & {
  /** When a shared load started at the earliest; without it the events are loaded by the run itself. */
  since?: number;
};

/** One run over one member's calendar. */
interface Run {
  syncId: string;
  tenantId: string;
  token: string;
  ctx: SyncContext;
  appUrl: string;
  calendarId: string;
  recreated: boolean;
  deps: PushDeps;
  loadEvents: LoadEvents;
  /** Waits until the next Google write is due. */
  pace(): Promise<void>;
}

async function openRun(
  syncId: string, tenantId: string, personKey: string, calendarId: string, lease: store.SyncLease, deps: PushDeps,
  loadEvents: LoadEvents = loadViewEvents,
): Promise<Run> {
  const sealed = await store.readSealedToken(syncId);
  if (!sealed) throw new Error('calendar sync: no stored token');
  const { clientId, clientSecret, tokenKey } = deps.secrets();
  const token = await deps.google.refreshAccess(openToken(sealed, tokenKey, store.tokenKeyOf(syncId)), clientId, clientSecret);
  const [ctx, appUrl] = await Promise.all([
    loadSyncContext(tenantId, personKey, zurichStoreDate(new Date(deps.now()))),
    deps.appUrl(tenantId),
  ]);
  return { syncId, tenantId, token, ctx, appUrl, calendarId, recreated: false, deps, loadEvents, pace: lease.pace };
}

async function createCalendar(run: Run): Promise<void> {
  const sync = await store.readSync(run.syncId);
  if (!sync || sync.state === 'revoked') throw new SyncGoneError();
  // hashes of a previous calendar go first: interrupted here, the next run writes everything again
  await store.deleteEventState(run.syncId);
  const title = `Kring – ${(await appNameFor(run.tenantId)) || run.tenantId}`;
  await run.pace();
  run.calendarId = await run.deps.google.createCalendar(run.token, title);
  if (!(await store.writeCalendarId(run.syncId, run.calendarId))) throw new SyncGoneError();
}

/** caleventKey → its comments, tenant-filtered. */
async function loadComments(tenantId: string, caleventKeys: string[]): Promise<Map<string, CommentModel[]>> {
  const byEvent = new Map<string, CommentModel[]>();
  for (let i = 0; i < caleventKeys.length; i += 30) {
    const parents = caleventKeys.slice(i, i + 30).map(key => `calevent.${key}`);
    const snap = await getFirestore().collection(CommentCollection).where('parentKey', 'in', parents).get();
    for (const doc of snap.docs) {
      const comment = doc.data() as CommentModel;
      if (!comment.tenants?.includes(tenantId)) continue;
      const key = caleventKeyFromParent(comment.parentKey);
      byEvent.set(key, [...(byEvent.get(key) ?? []), comment]);
    }
  }
  return byEvent;
}

/** Writes one event unless Google already has this content. true = written. */
async function writeEvent(run: Run, event: CalEventModel, comments: CommentModel[], storedHash: string | undefined): Promise<boolean> {
  const ev = toGcalEvent(event, comments, run.appUrl);
  const hash = contentHash(ev);
  if (hash === storedHash) return false;

  const { google } = run.deps;
  const patch = async (): Promise<boolean> => {
    await run.pace();
    return (await google.patchEvent(run.token, run.calendarId, ev)) === 'ok';
  };
  // an event written before is patched; 'gone' falls through to an insert
  if (storedHash === undefined || !(await patch())) {
    await run.pace();
    const inserted = await google.insertEvent(run.token, run.calendarId, ev);
    if (inserted === 'noCalendar') throw new CalendarGoneError('google calendar is gone');
    // the id is taken, also by a deleted event: the patch (status 'confirmed') brings it back
    if (inserted === 'exists' && !(await patch())) throw new Error('google event exists but cannot be patched');
  }
  await store.saveHash(run.syncId, event.okey, hash);
  return true;
}

/**
 * Removals first, so that no refused write keeps a cancelled event in Google. An event Google rejects (400) is
 * skipped and reported at the end; everything else (auth, rate limit, 5xx) stops the run at once.
 */
async function writeView(run: Run): Promise<{ written: number; removed: number }> {
  const events = await run.loadEvents(run.ctx);
  const comments = await loadComments(run.tenantId, events.map(e => e.okey));
  const hashes = await store.readHashes(run.syncId);
  const inView = new Set(events.map(e => e.okey));
  let removed = 0;
  for (const key of hashes.keys()) {
    if (inView.has(key)) continue;
    await removeEvent(run, key);
    removed++;
  }
  let written = 0;
  let rejected: Error | undefined;
  for (const event of events) {
    try {
      if (await writeEvent(run, event, comments.get(event.okey) ?? [], hashes.get(event.okey))) written++;
    } catch (err) {
      if (!(err instanceof gcal.GcalError && err.status === 400)) throw err;
      logger.warn('calendarSync: event rejected', { syncId: run.syncId, caleventKey: event.okey });
      rejected = err;
    }
  }
  if (rejected) throw rejected;
  return { written, removed };
}

async function removeEvent(run: Run, caleventKey: string): Promise<void> {
  await run.pace();
  await run.deps.google.deleteEvent(run.token, run.calendarId, googleEventId(caleventKey));
  await store.deleteHash(run.syncId, caleventKey);
}

/** A new calendar and the whole view in it; a calendar that is gone again in this run is an error. */
async function recreate(run: Run): Promise<{ written: number; removed: number }> {
  if (run.recreated) throw new Error('google calendar is gone again after being recreated');
  run.recreated = true;
  await createCalendar(run);
  return writeAll(run);
}

async function writeAll(run: Run): Promise<{ written: number; removed: number }> {
  try {
    return await writeView(run);
  } catch (err) {
    if (err instanceof CalendarGoneError) return recreate(run);
    throw err;
  }
}

/** The member took the access back: forget the token and everything written, and tell them once. */
async function revoke(syncId: string, tenantId: string, personKey: string, deps: PushDeps): Promise<void> {
  const first = await store.updateSync(syncId, { state: 'revoked', error: '' });
  await store.deleteSealedToken(syncId);
  await store.deleteState(syncId);
  if (!first) return;
  const title = 'Kalender-Abgleich beendet';
  const body = 'Die Verbindung zu deinem Google Kalender wurde getrennt. Du kannst sie in der App neu herstellen.';
  const brand = brandOf(await tenantLinks(tenantId));
  await deps.notify({
    personKeys: [personKey],
    tenantId,
    push: { source: 'event', type: 'calevent', tenantId, title, body, url: '/calevent/my/c-calevents', channelId: 'calsync' },
    email: () => ({ subject: title, html: layout(brand, `<p>${body}</p>`) }),
    ruleKey: `calsync:${syncId}`,
    context: 'calendarSync',
  });
}

/** Records the outcome. A revoked token ends the sync; every other error is stored and rethrown. */
async function guarded<T>(syncId: string, tenantId: string, personKey: string, deps: PushDeps, work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof SyncGoneError) return undefined;
    // the lease was lost: another run is at work, and this says nothing about the sync
    if (err instanceof store.SyncBusyError) throw err;
    if (err instanceof gdrive.TokenRevokedError) {
      await revoke(syncId, tenantId, personKey, deps);
      return undefined;
    }
    // name and message only: our errors carry a status and Google's reason, never tokens or content
    logger.error('calendarSync: push failed', { syncId, error: err instanceof Error ? err.name : 'unknown', detail: err instanceof Error ? err.message : '' });
    await store.updateSync(syncId, { state: 'error', error: ERROR_KEY });
    throw err;
  }
}

const syncedAt = (deps: PushDeps): string => zurichStoreDateTime(new Date(deps.now()));

async function fullRun(syncId: string, deps: PushDeps, loadEvents?: LoadEvents): Promise<{ written: number; removed: number }> {
  return store.withSyncLock(syncId, async lease => {
    const sync = await store.readSync(syncId);
    if (!sync || sync.state === 'revoked') return { written: 0, removed: 0 };
    const [tenantId] = sync.tenants;
    // before anything is loaded: a change marked after this may be missing from what the run writes
    const loadedAt = loadEvents?.since ?? deps.now();

    const counts = await guarded(syncId, tenantId, sync.personKey, deps, async () => {
      const calendarId = await store.readCalendarId(syncId);
      const run = await openRun(syncId, tenantId, sync.personKey, calendarId ?? '', lease, deps, loadEvents);
      let result: { written: number; removed: number };
      // a deleted calendar with nothing to write would otherwise never be noticed
      if (calendarId && !(await deps.google.getCalendar(run.token, calendarId))) {
        result = await recreate(run);
      } else {
        if (!calendarId) await createCalendar(run);
        result = await writeAll(run);
      }
      await store.updateSync(syncId, { state: 'active', error: '', syncedAt: syncedAt(deps) });
      await store.clearPending(syncId, loadedAt);
      return result;
    });
    return counts ?? { written: 0, removed: 0 };
  }, deps);
}

/**
 * The whole view of one member; creates the calendar when there is none or it was deleted. Every attempt is
 * recorded, failed and busy ones too, so that no member stays at the head of a job's queue.
 */
export async function syncAll(
  syncId: string, deps: PushDeps = realPushDeps, loadEvents?: LoadEvents,
): Promise<{ written: number; removed: number }> {
  try {
    return await fullRun(syncId, deps, loadEvents);
  } finally {
    // never hides the run's own outcome
    await store.markFullRun(syncId, deps.now()).catch(() => logger.warn('calendarSync: full run not recorded', { syncId }));
  }
}

/**
 * One event, as it is stored now (never a trigger's snapshot). Without a calendar nothing happens:
 * the full run creates it. An 'error' state stays: only a full run shows that everything is written
 * again.
 */
export async function syncEvent(syncId: string, caleventKey: string, deps: PushDeps = realPushDeps): Promise<void> {
  await store.withSyncLock(syncId, async lease => {
    const sync = await store.readSync(syncId);
    if (!sync || sync.state === 'revoked') return;
    const [tenantId] = sync.tenants;

    await guarded(syncId, tenantId, sync.personKey, deps, async () => {
      const calendarId = await store.readCalendarId(syncId);
      if (!calendarId) return;
      const snap = await getFirestore().collection(CalEventCollection).doc(caleventKey).get();
      const event = snap.exists ? ({ ...snap.data(), okey: snap.id }) as CalEventModel : undefined;
      const storedHash = await store.readHash(syncId, caleventKey);
      const ctx = await loadSyncContext(tenantId, sync.personKey, zurichStoreDate(new Date(deps.now())));
      const inView = !!event && !!sync.personKey && isEventInView(event, ctx);
      if (!inView && storedHash === undefined) return;

      const comments = inView ? (await loadComments(tenantId, [caleventKey])).get(caleventKey) ?? [] : [];
      // decided before the token is refreshed: an unchanged event costs no call to Google
      if (inView && contentHash(toGcalEvent(event, comments, await deps.appUrl(tenantId))) === storedHash) return;

      const run = await openRun(syncId, tenantId, sync.personKey, calendarId, lease, deps);
      try {
        if (inView) await writeEvent(run, event, comments, storedHash);
        else await removeEvent(run, caleventKey);
      } catch (err) {
        if (!(err instanceof CalendarGoneError)) throw err;
        await recreate(run);
      }
      await store.updateSync(syncId, { syncedAt: syncedAt(deps) });
    });
  }, deps);
}
