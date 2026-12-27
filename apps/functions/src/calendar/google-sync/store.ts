// apps/functions/src/calendar/google-sync/store.ts
//
// What one calendar sync keeps in Firestore (spec 1.244): the member's `calendar-syncs` doc, the
// sealed refresh token, and `_calendarSyncState/{syncId}` { calendarId } with one `events/{caleventKey}`
// { hash } per event written to Google. Token and state are keyed by the syncId alone, so they can be
// removed when the `calendar-syncs` doc is already gone.

import { getFirestore } from 'firebase-admin/firestore';
import { CalendarSyncCollection, CalendarSyncModel, ProviderTokenCollection, ProviderTokenDoc } from '@okr/shared-models';

export const CalendarSyncStateCollection = '_calendarSyncState';

/** Id of the sealed token doc, and the `aad` its seal is bound to. */
export const tokenKeyOf = (syncId: string): string => `calsync_${syncId}`;

const syncRef = (syncId: string) => getFirestore().collection(CalendarSyncCollection).doc(syncId);
const tokenRef = (syncId: string) => getFirestore().collection(ProviderTokenCollection).doc(tokenKeyOf(syncId));
const stateRef = (syncId: string) => getFirestore().collection(CalendarSyncStateCollection).doc(syncId);
const eventsRef = (syncId: string) => stateRef(syncId).collection('events');

export async function readSync(syncId: string): Promise<CalendarSyncModel | undefined> {
  const snap = await syncRef(syncId).get();
  return snap.exists ? ({ ...snap.data(), okey: snap.id }) as CalendarSyncModel : undefined;
}

/**
 * Updates the sync doc, unless it was deleted or revoked in the meantime (a running sync must not
 * bring a disconnected member back). true = written.
 */
export async function updateSync(syncId: string, patch: Partial<CalendarSyncModel>): Promise<boolean> {
  return getFirestore().runTransaction(async tx => {
    const snap = await tx.get(syncRef(syncId));
    if (!snap.exists || snap.data()?.['state'] === 'revoked') return false;
    tx.update(syncRef(syncId), { ...patch });
    return true;
  });
}

export async function readSealedToken(syncId: string): Promise<string | undefined> {
  return ((await tokenRef(syncId).get()).data() as ProviderTokenDoc | undefined)?.sealed;
}

export async function deleteSealedToken(syncId: string): Promise<void> {
  await tokenRef(syncId).delete();
}

export async function readCalendarId(syncId: string): Promise<string | undefined> {
  return (await stateRef(syncId).get()).data()?.['calendarId'] as string | undefined;
}

export async function writeCalendarId(syncId: string, calendarId: string): Promise<void> {
  await stateRef(syncId).set({ calendarId });
}

/** caleventKey → hash of what was last written to Google. */
export async function readHashes(syncId: string): Promise<Map<string, string>> {
  const snap = await eventsRef(syncId).get();
  return new Map(snap.docs.map(d => [d.id, String(d.data()?.['hash'] ?? '')]));
}

export async function readHash(syncId: string, caleventKey: string): Promise<string | undefined> {
  return (await eventsRef(syncId).doc(caleventKey).get()).data()?.['hash'] as string | undefined;
}

export async function saveHash(syncId: string, caleventKey: string, hash: string): Promise<void> {
  await eventsRef(syncId).doc(caleventKey).set({ hash });
}

export async function deleteHash(syncId: string, caleventKey: string): Promise<void> {
  await eventsRef(syncId).doc(caleventKey).delete();
}

export async function deleteEventState(syncId: string): Promise<void> {
  const { docs } = await eventsRef(syncId).get();
  for (let i = 0; i < docs.length; i += 500) {
    const batch = getFirestore().batch();
    docs.slice(i, i + 500).forEach(d => batch.delete(d.ref));
    await batch.commit();
  }
}

/** Forgets the calendar and everything written to it. */
export async function deleteState(syncId: string): Promise<void> {
  await deleteEventState(syncId);
  await stateRef(syncId).delete();
}
