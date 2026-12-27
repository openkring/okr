// apps/functions/src/calendar/google-sync/triggers.ts
//
// Keeps the Google calendars in step with what changes in Firestore (spec 1.244): an event or a comment on it is
// written through to every connected member of its tenants; a deleted `calendar-syncs` row (member erasure,
// tenant exit) ends what is left of the connection.
//
// The event and comment triggers do not retry: a change that is missed (a busy sync, a failed write) is
// repaired by the next full run — the half-hourly retry for 'error' syncs, the nightly run for all.

import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { onDocumentDeleted, onDocumentWritten } from 'firebase-functions/v2/firestore';
import { CalEventCollection, CalendarSyncCollection, CommentCollection } from '@okr/shared-models';

import { caleventKeyFromParent } from '../recipients';
import { disconnectSync } from './callable';
import { syncEvent } from './push';
import { CALSYNC_SECRETS } from './secrets';
import { SyncBusyError } from './store';

const REGION = 'europe-west6';
/** Members written at the same time. */
const PARALLEL = 10;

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

/** Ids of the 'active' syncs of the tenants; 'error' ones wait for a full run. */
async function activeSyncIds(tenants: string[]): Promise<string[]> {
  const ids = new Set<string>();
  for (const tenantId of tenants) {
    // one equality filter only: needs no composite index
    const snap = await getFirestore().collection(CalendarSyncCollection).where('tenants', 'array-contains', tenantId).get();
    snap.docs.filter(d => d.data()['state'] === 'active').forEach(d => ids.add(d.id));
  }
  return [...ids];
}

async function syncMembers(tenants: string[], caleventKey: string, deps: TriggerDeps): Promise<void> {
  const ids = await activeSyncIds([...new Set(tenants)]);
  for (let i = 0; i < ids.length; i += PARALLEL) {
    await Promise.all(ids.slice(i, i + PARALLEL).map(async syncId => {
      try {
        await deps.syncEvent(syncId, caleventKey);
      } catch (err) {
        // one member never stops the others; the name only, never content
        logger.warn('calendarSync: change not written, left to the next full run', { syncId, caleventKey, error: errName(err) });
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
  if (!caleventKey) return;
  await syncMembers([...(before?.tenants ?? []), ...(after?.tenants ?? [])], caleventKey, deps);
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
