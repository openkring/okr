// apps/functions/src/calendar/google-sync/triggers.ts
//
// Keeps the Google calendars in step with what changes in Firestore (spec 1.244): an event or a comment on it is
// written through to every connected member of its tenants; a deleted `calendar-syncs` row (member erasure,
// tenant exit) ends what is left of the connection.
//
// The event and comment triggers do not retry. A change skipped because the sync was busy marks it `pending`, a
// failed write leaves it in 'error': the half-hourly retry runs both again. The nightly run repairs the rest.

import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { onDocumentDeleted, onDocumentWritten } from 'firebase-functions/v2/firestore';
import { CalEventCollection, CalendarSyncCollection, CalendarSyncModel, CommentCollection } from '@okr/shared-models';

import { caleventKeyFromParent } from '../recipients';
import { disconnectSync } from './callable';
import { eligibility } from './eligibility';
import { syncEvent } from './push';
import { CALSYNC_SECRETS } from './secrets';
import { SyncBusyError, markPending } from './store';

const REGION = 'europe-west6';
/** Members written at the same time. */
const PARALLEL = 10;
/** A document id we accept from a comment; '.' and '..' do not match. */
const CALEVENT_KEY = /^[A-Za-z0-9_-]+$/;

export interface TriggerDeps {
  syncEvent(syncId: string, caleventKey: string): Promise<void>;
  disconnectSync(syncId: string, accountEmail: string | undefined, options: { onlyIfGone: boolean }): Promise<void>;
}

const realTriggerDeps: TriggerDeps = {
  syncEvent: (syncId, caleventKey) => syncEvent(syncId, caleventKey),
  disconnectSync: (syncId, accountEmail, options) => disconnectSync(syncId, accountEmail, undefined, options),
};

const errName = (err: unknown) => (err instanceof Error ? err.name : 'unknown');

interface Written { tenants?: string[]; parentKey?: string }

/** The 'active' syncs of the tenants; 'error' ones wait for a full run. */
async function activeSyncs(tenants: string[]): Promise<CalendarSyncModel[]> {
  const syncs = new Map<string, CalendarSyncModel>();
  for (const tenantId of tenants) {
    // one equality filter only: needs no composite index
    const snap = await getFirestore().collection(CalendarSyncCollection).where('tenants', 'array-contains', tenantId).get();
    snap.docs.filter(d => d.data()['state'] === 'active').forEach(d => syncs.set(d.id, { ...(d.data() as CalendarSyncModel), okey: d.id }));
  }
  return [...syncs.values()];
}

async function syncMembers(tenants: string[], caleventKey: string, deps: TriggerDeps): Promise<void> {
  const syncs = await activeSyncs([...new Set(tenants)]);
  const maySync = eligibility();
  for (let i = 0; i < syncs.length; i += PARALLEL) {
    await Promise.all(syncs.slice(i, i + PARALLEL).map(async sync => {
      const syncId = sync.okey;
      try {
        // nothing more is written for a connection that has to end; the nightly run ends it
        if (await maySync(sync)) await deps.syncEvent(syncId, caleventKey);
      } catch (err) {
        // one member never stops the others; the name only, never content
        logger.warn('calendarSync: change not written, left to the next full run', { syncId, caleventKey, error: errName(err) });
        if (!(err instanceof SyncBusyError)) return;
        await markPending(syncId, Date.now())
          .catch(() => logger.warn('calendarSync: pending change not recorded', { syncId }));
      }
    }));
  }
}

export async function handleCaleventWritten(
  caleventKey: string, before: Written | undefined, after: Written | undefined, deps: TriggerDeps = realTriggerDeps,
): Promise<void> {
  await syncMembers([...(before?.tenants ?? []), ...(after?.tenants ?? [])], caleventKey, deps);
}

export async function handleCommentWritten(before: Written | undefined, after: Written | undefined, deps: TriggerDeps = realTriggerDeps): Promise<void> {
  const caleventKey = caleventKeyFromParent((after ?? before)?.parentKey);
  // parentKey is written by clients: only a plain document id goes into a path
  if (!CALEVENT_KEY.test(caleventKey)) return;
  const event = (await getFirestore().collection(CalEventCollection).doc(caleventKey).get()).data() as Written | undefined;
  const tenants = [...(before?.tenants ?? []), ...(after?.tenants ?? [])].filter(t => event?.tenants?.includes(t));
  if (tenants.length === 0) return;
  await syncMembers(tenants, caleventKey, deps);
}

/**
 * Removes Google calendar, grant, token and state of a deleted row. When `disconnect` deleted it, nothing is
 * left and nothing happens; a connection made again since is left alone. Throws so that the trigger retries.
 */
export async function handleSyncDeleted(syncId: string, accountEmail: string | undefined, deps: TriggerDeps = realTriggerDeps): Promise<void> {
  try {
    await deps.disconnectSync(syncId, accountEmail, { onlyIfGone: true });
  } catch (err) {
    if (!(err instanceof SyncBusyError)) logger.error('calendarSync: cleanup of a deleted sync failed', { syncId, error: errName(err) });
    throw err;
  }
}

const OPTIONS = {
  region: REGION,
  secrets: CALSYNC_SECRETS,
  // up to 45 s lock wait per member plus a refill of a whole calendar; 540 s is the most an event trigger gets
  timeoutSeconds: 540,
  memory: '512MiB' as const,
  maxInstances: 5,
};

const dataOf = (snap: { exists: boolean; data(): unknown } | undefined): Written | undefined =>
  snap?.exists ? (snap.data() as Written) : undefined;

export const onCalendarSyncEvent = onDocumentWritten({ ...OPTIONS, document: `${CalEventCollection}/{id}` }, async event => {
  await handleCaleventWritten(event.params['id'], dataOf(event.data?.before), dataOf(event.data?.after));
});

export const onCalendarSyncComment = onDocumentWritten({ ...OPTIONS, document: `${CommentCollection}/{id}` }, async event => {
  await handleCommentWritten(dataOf(event.data?.before), dataOf(event.data?.after));
});

export const onCalendarSyncDeleted = onDocumentDeleted({ ...OPTIONS, document: `${CalendarSyncCollection}/{id}`, retry: true }, async event => {
  await handleSyncDeleted(event.params['id'], event.data?.data()['accountEmail'] as string | undefined);
});
