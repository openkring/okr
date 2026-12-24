/**
 * Callables of «Externen Kalender abonnieren» (spec 1.240 §3, §6.1): subscribe, refresh now, unsubscribe.
 * The nightly run is `runExternalCalendarSync` (external-feed.sync.ts), started from the nightly maintenance slot.
 *
 * - Rights (E6): admin / privileged for every subscribed calendar; the admin of the owning group for a group calendar.
 * - Subscribe checks and test-loads the feed BEFORE it creates anything: a bad address or a feed that is not a
 *   calendar leaves no calendar behind. The calendar's tenant is the caller's tenant, never client input.
 * - Refresh: at most once per 5 minutes per calendar (E1), counted from the last successful sync AND from the last
 *   attempt (a server-only `_rateLimits` marker), so a failing feed cannot be hammered either.
 * - Unsubscribe archives (deleting-models: `getDeletePatch`, never delete) the calendar and its imported events.
 * - The feed address may carry a private token: only its hostname is ever logged (§6.3), and only the functions read
 *   it (Ruling 18): it lives in `_calendarSources/{calendarKey}`; the calendar shows `https://<host>/…`.
 */
import { HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore';

import { NAME_LENGTH } from '@okr/shared-constants';
import { CalendarCollection, CalendarModel, CalEventCollection, type UserModel } from '@okr/shared-models';
import { addIndexElement, getDeletePatch, hasRole, zurichStoreDate, zurichStoreDateTime } from '@okr/shared-util-core';

import { checkRateLimit as checkCallerRate } from '../matrix-simple/shared';
import { checkRateLimit as checkDurableRate } from '../pdf/rate-limiter';
import { onSecureCall } from '../_shared/secure-call';
import { errorCodeOf, fetchFeed, FeedError, FeedFetchError, normalizeFeedUrl } from './external-feed.fetch';
import { IsolatedParseResult, parseFeedIsolated } from './external-feed.isolated';
import { MAX_URL_LENGTH } from './external-feed.logic';
import { CALENDAR_SOURCES_COLLECTION, CalendarSourceDoc, chunkWrites, firestoreSyncDeps, isLiveGroupOfTenant, syncExternalCalendar, WINDOW_MONTHS_BACK, WINDOW_MONTHS_FORWARD, WRITE_BATCH_SIZE } from './external-feed.sync';
import { computeWindow } from './feed.util';
import { isGroupAdminInTenant, isCalendarGroupAdmin } from './invite-guest';

/** E8: subscribed calendars per tenant (archived ones do not count). */
export const MAX_SUBSCRIPTIONS_PER_TENANT = 20;
/** E1: «Jetzt aktualisieren» at most once per 5 minutes per calendar. */
export const REFRESH_MIN_INTERVAL_MS = 5 * 60_000;
/** Subscribe test-loads a foreign address: bound how often one user may make the function do that. */
const SUBSCRIBE_MAX_PER_HOUR = 10;

// a feed load takes up to ~20 s fetch + 15 s parse, then the writes of up to 2 000 events (F5b)
const OPTIONS = { cors: true, region: 'europe-west6', enforceAppCheck: true, timeoutSeconds: 120, memory: '512MiB' } as const;

export interface SubscribeInput { url: string; name: string; owner: string; isPublic: boolean }

/* ------------------------------------------------------------------------------------------------ pure */

/** E6: admin / privileged for every calendar; the group admin only for the calendar of the group (`group.<key>`). */
export function mayManageExternalCalendar(roles: Record<string, unknown> | undefined, owner: string, isGroupAdmin: boolean): boolean {
  const holder = { roles: roles ?? {} } as UserModel;
  if (hasRole('admin', holder) || hasRole('privileged', holder)) return true;
  return owner.startsWith('group.') && isGroupAdmin;
}

const isDocKey = (k: unknown): k is string =>
  typeof k === 'string' && k.length > 0 && k.length <= 1500 && !k.includes('/') && k !== '.' && k !== '..';

/** Shape check of the subscribe request; the name is trimmed. `undefined` = malformed. */
export function validateSubscribeInput(data: unknown): SubscribeInput | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const d = data as Record<string, unknown>;
  if (typeof d['url'] !== 'string' || d['url'].length === 0 || d['url'].length > MAX_URL_LENGTH) return undefined;
  if (typeof d['name'] !== 'string') return undefined;
  const name = d['name'].trim();
  if (name.length === 0 || name.length > NAME_LENGTH) return undefined;
  const owner = d['owner'];
  if (typeof owner !== 'string') return undefined;
  if (owner !== 'tenant' && !(owner.startsWith('group.') && isDocKey(owner.slice('group.'.length)) && !owner.slice('group.'.length).includes('.'))) return undefined;
  if (typeof d['isPublic'] !== 'boolean') return undefined;
  return { url: d['url'], name, owner, isPublic: d['isPublic'] };
}

/** The calendar key of a refresh / unsubscribe request, or `undefined`. */
export function validateCalendarKeyInput(data: unknown): string | undefined {
  const k = typeof data === 'object' && data !== null ? (data as Record<string, unknown>)['calendarKey'] : undefined;
  return isDocKey(k) ? k : undefined;
}

/** E1: the last successful sync (a Zurich StoreDateTime) is less than 5 minutes ago. */
export function refreshTooSoon(sourceSyncedAt: string | undefined, now: Date): boolean {
  if (!sourceSyncedAt) return false;
  return sourceSyncedAt > zurichStoreDateTime(new Date(now.getTime() - REFRESH_MIN_INTERVAL_MS));
}

/** The non-secret display form of a feed address kept on the calendar: origin + '/…' (Ruling 18). */
export function sourceDisplayUrl(url: string): string {
  return `${new URL(url).origin}/…`;
}

/** An existing, not archived group of the tenant (M2); shared with the nightly run (external-feed.sync.ts). */
export { isLiveGroupOfTenant };

/**
 * The calendar doc (without okey) and its functions-only source doc. The full address goes ONLY into `source`;
 * the calendar carries the display form. Owner: the tenant's own org (`org.<tenantId>`, like every existing tenant
 * calendar) or `group.<groupKey>`.
 */
export function buildSubscribedCalendar(input: SubscribeInput, url: string, tenantId: string, groupKey: string):
  { calendar: Record<string, unknown>; source: CalendarSourceDoc } {
  const calendar: Record<string, unknown> = {
    ...new CalendarModel(tenantId),
    tenants: [tenantId],
    isArchived: false,
    name: input.name,
    title: input.name,
    index: addIndexElement('', 'n', input.name),
    owner: groupKey ? `group.${groupKey}` : `org.${tenantId}`,
    isPublic: input.isPublic,
    sourceUrl: sourceDisplayUrl(url),
  };
  delete calendar['okey'];
  return { calendar, source: { url, tenants: [tenantId] } };
}

/** A calevent that names the calendar being unsubscribed (the fields `planUnsubscribeEvents` reads). */
export interface UnsubscribeEvent { okey: string; externalUid: string; isArchived: boolean; tenants: string[]; calendars: string[] }

/**
 * What an unsubscribe does to the caller tenant's events in the calendar (deleting-models, F1):
 * - imported events (`externalUid`) are archived — or the tenant detached (`getDeletePatch`);
 * - a manual event (from before the calendar became read-only) only loses the calendar (`detach`) when it keeps
 *   another one; one with no other calendar is left as it is and only counted — a manual event is never archived.
 * Archived events and events of other tenants are not touched.
 */
export function planUnsubscribeEvents(events: UnsubscribeEvent[], calendarKey: string, tenantId: string):
  { archive: { okey: string; patch: Record<string, unknown> }[]; detach: string[]; leftAlone: number } {
  const archive: { okey: string; patch: Record<string, unknown> }[] = [];
  const detach: string[] = [];
  let leftAlone = 0;
  for (const ev of events) {
    if (ev.isArchived || !ev.tenants.includes(tenantId)) continue;
    if (ev.externalUid !== '') {
      const patch = getDeletePatch(ev.tenants, tenantId);
      if (Object.keys(patch).length > 0) archive.push({ okey: ev.okey, patch });
    } else if (ev.calendars.some((c) => c !== calendarKey)) {
      detach.push(ev.okey);
    } else {
      leftAlone += 1;
    }
  }
  return { archive, detach, leftAlone };
}

/** Hostname of a feed address — the only part of it that may be logged. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/* ------------------------------------------------------------------------------------------------ caller */

interface Caller { uid: string; tenantId: string; personKey: string; roles: Record<string, unknown> }

async function loadCaller(db: Firestore, uid: string | undefined): Promise<Caller> {
  if (!uid) throw new HttpsError('unauthenticated', 'Must be authenticated');
  const user = (await db.collection('users').doc(uid).get()).data();
  const tenantId: string = ((user?.['tenants'] ?? []) as string[])[0] ?? '';
  if (!user || user['isArchived'] === true || !tenantId) throw new HttpsError('permission-denied', 'not-allowed');
  // roles live on users/{uid}.roles (role claims are never minted)
  return { uid, tenantId, personKey: String(user['personKey'] ?? ''), roles: (user['roles'] ?? {}) as Record<string, unknown> };
}

interface StoredCalendar { owner: string; tenants: string[]; isArchived: boolean; sourceUrl: string; sourceSyncedAt: string }

/** The subscribed calendar of the caller's tenant that the caller may manage, else a denial. */
async function loadManagedCalendar(db: Firestore, caller: Caller, calendarKey: string): Promise<StoredCalendar> {
  const d = (await db.collection(CalendarCollection).doc(calendarKey).get()).data();
  const cal: StoredCalendar | undefined = d ? {
    owner: typeof d['owner'] === 'string' ? d['owner'] : '',
    tenants: Array.isArray(d['tenants']) ? (d['tenants'] as string[]) : [],
    isArchived: d['isArchived'] === true,
    sourceUrl: typeof d['sourceUrl'] === 'string' ? d['sourceUrl'] : '',
    sourceSyncedAt: typeof d['sourceSyncedAt'] === 'string' ? d['sourceSyncedAt'] : '',
  } : undefined;
  if (!cal || !cal.tenants.includes(caller.tenantId)) throw new HttpsError('not-found', 'not-found');
  if (!cal.sourceUrl) throw new HttpsError('invalid-argument', 'not-external');
  const groupAdmin = cal.owner.startsWith('group.') && !hasRole('privileged', { roles: caller.roles } as UserModel)
    ? await isCalendarGroupAdmin(db, [calendarKey], caller.personKey, caller.tenantId)
    : false;
  if (!mayManageExternalCalendar(caller.roles, cal.owner, groupAdmin)) throw new HttpsError('permission-denied', 'not-allowed');
  return cal;
}

/** Non-archived subscribed calendars of the tenant (array-contains only: no composite index). */
async function countSubscriptions(db: Firestore, tenantId: string, tx?: FirebaseFirestore.Transaction): Promise<number> {
  const q = db.collection(CalendarCollection).where('tenants', 'array-contains', tenantId).select('sourceUrl', 'isArchived');
  const snap = tx ? await tx.get(q) : await q.get();
  return snap.docs.filter((d) => d.get('isArchived') !== true && typeof d.get('sourceUrl') === 'string' && d.get('sourceUrl') !== '').length;
}

/**
 * The first sync after the calendar was created (Ruling 23): a throw becomes `internal / http-error`, so the client
 * shows its text instead of a raw error. The calendar stays; the nightly run retries it. Logs the host and code only.
 */
export async function runFirstSync<T>(host: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    logger.warn('subscribeExternalCalendar: first sync threw', { host, code: errorCodeOf(err) });
    throw new HttpsError('internal', 'http-error');
  }
}

/* ------------------------------------------------------------------------------------------------ callables */

export const subscribeExternalCalendar = onSecureCall('subscribeExternalCalendar', OPTIONS,
  async (request): Promise<{ calendarKey: string; written: number; skipped: number }> => {
    const db = getFirestore();
    const caller = await loadCaller(db, request.auth?.uid);
    const input = validateSubscribeInput(request.data);
    if (!input) throw new HttpsError('invalid-argument', 'invalid-input');

    const groupKey = input.owner.startsWith('group.') ? input.owner.slice('group.'.length) : '';
    const isGroupAdmin = groupKey ? await isGroupAdminInTenant(db, groupKey, caller.personKey, caller.tenantId) : false;
    if (!mayManageExternalCalendar(caller.roles, input.owner, isGroupAdmin)) throw new HttpsError('permission-denied', 'not-allowed');
    if (groupKey) {
      // admin / privileged pass without being group admin: the group must still be a live group of the tenant (M2)
      const group = (await db.collection('groups').doc(groupKey).get()).data();
      if (!isLiveGroupOfTenant(group, caller.tenantId)) throw new HttpsError('invalid-argument', 'invalid-input');
    }
    checkCallerRate(caller.uid, 'subscribeExternalCalendar', SUBSCRIBE_MAX_PER_HOUR, 3_600_000);

    let url: string;
    try {
      url = normalizeFeedUrl(input.url);
    } catch (err) {
      throw new HttpsError('invalid-argument', err instanceof FeedFetchError ? err.code : 'invalid-url');
    }
    const host = hostOf(url);
    if (await countSubscriptions(db, caller.tenantId) >= MAX_SUBSCRIPTIONS_PER_TENANT) throw new HttpsError('resource-exhausted', 'too-many-subscriptions');

    // test-load with the key the calendar will get; nothing is written before this succeeded
    const calendarRef = db.collection(CalendarCollection).doc();
    const now = new Date();
    const window = computeWindow(zurichStoreDate(now), WINDOW_MONTHS_BACK, WINDOW_MONTHS_FORWARD);
    let ics: string;
    let parsed: IsolatedParseResult;
    try {
      ics = await fetchFeed(url);
    } catch (err) {
      const code: FeedError = err instanceof FeedFetchError ? err.code : 'http-error';
      logger.info('subscribeExternalCalendar: feed refused', { host, code });
      throw new HttpsError('invalid-argument', code);
    }
    try {
      parsed = await parseFeedIsolated(ics, window, calendarRef.id);
    } catch {
      logger.info('subscribeExternalCalendar: feed refused', { host, code: 'not-a-calendar' });
      throw new HttpsError('invalid-argument', 'not-a-calendar');
    }
    if (parsed.timedOut) {
      logger.info('subscribeExternalCalendar: feed refused', { host, code: 'timeout' });
      throw new HttpsError('invalid-argument', 'timeout');
    }

    const { calendar, source } = buildSubscribedCalendar(input, url, caller.tenantId, groupKey);
    await db.runTransaction(async (tx) => {
      // re-counted inside the transaction: two parallel subscribes cannot both take the 20th place
      if (await countSubscriptions(db, caller.tenantId, tx) >= MAX_SUBSCRIPTIONS_PER_TENANT) throw new HttpsError('resource-exhausted', 'too-many-subscriptions');
      tx.create(calendarRef, calendar);
      tx.create(db.collection(CALENDAR_SOURCES_COLLECTION).doc(calendarRef.id), source);
    });

    // the one write path of the sync, fed with the feed already loaded (no second fetch)
    const result = await runFirstSync(host, () => syncExternalCalendar(db, calendarRef.id, now, {
      ...firestoreSyncDeps(db),
      fetchFeed: async () => ics,
      parse: async () => parsed,
    }));
    logger.info('subscribeExternalCalendar', { tenant: caller.tenantId, calendarKey: calendarRef.id, host, written: result.written, skipped: result.skipped, error: result.error ?? '' });
    // the first write failed (M1): the calendar stays and the nightly run retries it
    if (result.error) throw new HttpsError('internal', result.error);
    return { calendarKey: calendarRef.id, written: result.written, skipped: result.skipped };
  },
);

export const refreshExternalCalendar = onSecureCall('refreshExternalCalendar', OPTIONS,
  async (request): Promise<{ written: number; archived: number; skipped: number }> => {
    const db = getFirestore();
    const caller = await loadCaller(db, request.auth?.uid);
    const calendarKey = validateCalendarKeyInput(request.data);
    if (!calendarKey) throw new HttpsError('invalid-argument', 'invalid-input');
    const cal = await loadManagedCalendar(db, caller, calendarKey);
    if (cal.isArchived) throw new HttpsError('not-found', 'not-found');

    const now = new Date();
    if (refreshTooSoon(cal.sourceSyncedAt, now)) throw new HttpsError('resource-exhausted', 'too-soon');
    // the last ATTEMPT counts too (a failing feed keeps no sourceSyncedAt): per-calendar marker in _rateLimits
    await checkDurableRate(calendarKey, false, { scope: 'externalCalendarRefresh', minIntervalMs: REFRESH_MIN_INTERVAL_MS });

    const result = await syncExternalCalendar(db, calendarKey, now);
    logger.info('refreshExternalCalendar', { tenant: caller.tenantId, calendarKey, host: hostOf(cal.sourceUrl), written: result.written, archived: result.archived, error: result.error ?? '' });
    if (result.error) throw new HttpsError('invalid-argument', result.error);
    return { written: result.written, archived: result.archived, skipped: result.skipped };
  },
);

export const unsubscribeExternalCalendar = onSecureCall('unsubscribeExternalCalendar', OPTIONS,
  async (request): Promise<{ archived: number }> => {
    const db = getFirestore();
    const caller = await loadCaller(db, request.auth?.uid);
    const calendarKey = validateCalendarKeyInput(request.data);
    if (!calendarKey) throw new HttpsError('invalid-argument', 'invalid-input');
    // an already archived calendar is accepted: a second call finishes an archive that stopped half-way
    const cal = await loadManagedCalendar(db, caller, calendarKey);

    // the calendar first, so the nightly run stops picking it up; then its imported events (deleting-models)
    // the source doc (server-only, no user data) goes once the calendar is archived — not on a detach, where
    // another tenant keeps the subscription
    const patch = cal.isArchived ? { isArchived: true as const } : getDeletePatch(cal.tenants, caller.tenantId);
    if (!cal.isArchived && Object.keys(patch).length > 0) await db.collection(CalendarCollection).doc(calendarKey).update(patch);
    if ('isArchived' in patch) await db.collection(CALENDAR_SOURCES_COLLECTION).doc(calendarKey).delete();
    const snap = await db.collection(CalEventCollection).where('calendars', 'array-contains', calendarKey)
      .select('externalUid', 'isArchived', 'tenants', 'calendars').get();
    const plan = planUnsubscribeEvents(snap.docs.map((d) => ({
      okey: d.id,
      externalUid: typeof d.get('externalUid') === 'string' ? (d.get('externalUid') as string) : '',
      isArchived: d.get('isArchived') === true,
      tenants: Array.isArray(d.get('tenants')) ? (d.get('tenants') as string[]) : [],
      calendars: Array.isArray(d.get('calendars')) ? (d.get('calendars') as string[]) : [],
    })), calendarKey, caller.tenantId);
    const events = db.collection(CalEventCollection);
    const writes = [
      ...plan.archive.map((p) => ({ ref: events.doc(p.okey), patch: p.patch })),
      ...plan.detach.map((okey) => ({ ref: events.doc(okey), patch: { calendars: FieldValue.arrayRemove(calendarKey) } as Record<string, unknown> })),
    ];
    for (const chunk of chunkWrites(writes, () => 128, WRITE_BATCH_SIZE)) {
      const batch = db.batch();
      for (const w of chunk) batch.update(w.ref, w.patch);
      await batch.commit();
    }
    logger.info('unsubscribeExternalCalendar', {
      tenant: caller.tenantId, calendarKey, host: hostOf(cal.sourceUrl),
      archived: plan.archive.length, detached: plan.detach.length, manualLeftAlone: plan.leftAlone,
    });
    return { archived: plan.archive.length };
  },
);
