// apps/functions/src/calendar/google-sync/store.ts
//
// What one calendar sync keeps in Firestore (spec 1.244): the member's `calendar-syncs` doc, the
// sealed refresh token, and `_calendarSyncState/{syncId}` { calendarId } with one `events/{caleventKey}`
// { hash } per event written to Google, plus `lastFullRunAt` (the jobs' order) and
// `pending` (when a change was last skipped because the sync was busy; 0 = none). Token and state are keyed by the
// syncId alone, so they can be removed when the `calendar-syncs` doc is already gone.
//
// Whoever writes to a member's Google calendar or forgets its state does so under `withSyncLock`: the
// lease (`lockedUntil`, `lockOwner`) and the time of the last Google write (`lastWriteAt`) sit on the
// state doc.

import { randomUUID } from 'node:crypto';
import { getFirestore } from 'firebase-admin/firestore';
import { CalendarSyncCollection, CalendarSyncModel, ProviderTokenCollection, ProviderTokenDoc } from '@okr/shared-models';

export const CalendarSyncStateCollection = '_calendarSyncState';

/** Id of the sealed token doc, and the `aad` its seal is bound to. */
export const tokenKeyOf = (syncId: string): string => `calsync_${syncId}`;

/** Present and not revoked. */
const isLive = (sync: Record<string, unknown> | undefined): boolean => !!sync && sync['state'] !== 'revoked';

const syncRef = (syncId: string) => getFirestore().collection(CalendarSyncCollection).doc(syncId);
const tokenRef = (syncId: string) => getFirestore().collection(ProviderTokenCollection).doc(tokenKeyOf(syncId));
const stateRef = (syncId: string) => getFirestore().collection(CalendarSyncStateCollection).doc(syncId);
const eventsRef = (syncId: string) => stateRef(syncId).collection('events');

export async function readSync(syncId: string): Promise<CalendarSyncModel | undefined> {
  const snap = await syncRef(syncId).get();
  return snap.exists ? ({ ...snap.data(), okey: snap.id }) as CalendarSyncModel : undefined;
}

/** Connects, or reconnects, a member: overwrites whatever the doc held. */
export async function writeSync(sync: CalendarSyncModel): Promise<void> {
  const { okey, ...data } = sync;
  await syncRef(okey).set({ ...data });
}

export async function deleteSync(syncId: string): Promise<void> {
  await syncRef(syncId).delete();
}

/**
 * Updates the sync doc, unless it was deleted or revoked in the meantime (a running sync must not
 * bring a disconnected member back). true = written.
 */
export async function updateSync(syncId: string, patch: Partial<CalendarSyncModel>): Promise<boolean> {
  return getFirestore().runTransaction(async tx => {
    const snap = await tx.get(syncRef(syncId));
    if (!isLive(snap.data())) return false;
    tx.update(syncRef(syncId), { ...patch });
    return true;
  });
}

export async function readSealedToken(syncId: string): Promise<string | undefined> {
  return ((await tokenRef(syncId).get()).data() as ProviderTokenDoc | undefined)?.sealed;
}

export async function writeSealedToken(syncId: string, sealed: string): Promise<void> {
  const doc: ProviderTokenDoc = { sealed };
  await tokenRef(syncId).set(doc);
}

export async function deleteSealedToken(syncId: string): Promise<void> {
  await tokenRef(syncId).delete();
}

export async function readCalendarId(syncId: string): Promise<string | undefined> {
  return (await stateRef(syncId).get()).data()?.['calendarId'] as string | undefined;
}

/** false = the sync was deleted or revoked: no state is written for it. */
export async function writeCalendarId(syncId: string, calendarId: string): Promise<boolean> {
  return getFirestore().runTransaction(async tx => {
    if (!isLive((await tx.get(syncRef(syncId))).data())) return false;
    tx.set(stateRef(syncId), { calendarId }, { merge: true });
    return true;
  });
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

/** Forgets the calendar and everything written to it. A held lease survives; its release removes the doc. */
export async function deleteState(syncId: string): Promise<void> {
  await deleteEventState(syncId);
  await getFirestore().runTransaction(async tx => {
    const state = (await tx.get(stateRef(syncId))).data();
    const lockOwner = state?.['lockOwner'] as string | undefined;
    const lastFullRunAt = state?.['lastFullRunAt'] as number | undefined;
    const pending = state?.['pending'] as number | undefined;
    if (lockOwner) {
      tx.set(stateRef(syncId), {
        lockOwner, lockedUntil: state?.['lockedUntil'] ?? 0,
        ...(lastFullRunAt ? { lastFullRunAt } : {}), ...(pending ? { pending } : {}),
      });
    }
    else tx.delete(stateRef(syncId));
  });
}

/** When the last full run was attempted, 0 = never. The jobs take the members in this order. */
export async function readLastFullRun(syncId: string): Promise<number> {
  return Number((await stateRef(syncId).get()).data()?.['lastFullRunAt'] ?? 0);
}

/** Not for a sync that is gone or revoked: no state is written for it. */
export async function markFullRun(syncId: string, at: number): Promise<void> {
  await getFirestore().runTransaction(async tx => {
    if (!isLive((await tx.get(syncRef(syncId))).data())) return;
    tx.set(stateRef(syncId), { lastFullRunAt: at }, { merge: true });
  });
}

/** A change was not written because the sync was busy: the half-hourly retry runs it. Not for a dead sync. */
export async function markPending(syncId: string, at: number): Promise<void> {
  await getFirestore().runTransaction(async tx => {
    if (!isLive((await tx.get(syncRef(syncId))).data())) return;
    tx.set(stateRef(syncId), { pending: at }, { merge: true });
  });
}

/** A full run wrote everything it loaded at `loadedAt`; a later mark stays. */
export async function clearPending(syncId: string, loadedAt: number): Promise<void> {
  await getFirestore().runTransaction(async tx => {
    const pending = Number((await tx.get(stateRef(syncId))).data()?.['pending'] ?? 0);
    if (pending && pending < loadedAt) tx.set(stateRef(syncId), { pending: 0 }, { merge: true });
  });
}

/** The syncs with a skipped change; one field only, so no index to declare. */
export async function readPendingSyncIds(): Promise<string[]> {
  return (await getFirestore().collection(CalendarSyncStateCollection).where('pending', '>', 0).get()).docs.map(d => d.id);
}

/** Gap between two Google writes for one member, also across runs. */
const WRITE_GAP_MS = 120;
/** A crashed run blocks no longer than this; a running one renews before its writes. */
const LEASE_MS = 120_000;
const RENEW_MS = 30_000;
/** How long a run waits for a busy lease: below the 60 s a function has by default. */
const MAX_WAIT_MS = 45_000;
const FIRST_BACKOFF_MS = 250;
const MAX_BACKOFF_MS = 5_000;

/** Another run holds the lease. Says nothing about the sync itself, so it is never stored as its error. */
export class SyncBusyError extends Error {
  public constructor() {
    super('calendar sync is busy');
    this.name = 'SyncBusyError';
  }
}

export interface LockClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export interface SyncLease {
  /** Call before every Google write: waits out the gap and keeps the lease. */
  pace(): Promise<void>;
}

const realClock: LockClock = { now: () => Date.now(), sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) };

/** The time of the last write, or undefined while the lease is held by someone else. */
function takeLease(syncId: string, owner: string, now: number): Promise<{ lastWriteAt: number } | undefined> {
  return getFirestore().runTransaction(async tx => {
    const state = (await tx.get(stateRef(syncId))).data();
    if (Number(state?.['lockedUntil'] ?? 0) > now) return undefined;
    tx.set(stateRef(syncId), { lockOwner: owner, lockedUntil: now + LEASE_MS }, { merge: true });
    return { lastWriteAt: Number(state?.['lastWriteAt'] ?? 0) };
  });
}

async function renewLease(syncId: string, owner: string, now: number): Promise<void> {
  await getFirestore().runTransaction(async tx => {
    if ((await tx.get(stateRef(syncId))).data()?.['lockOwner'] !== owner) throw new SyncBusyError();
    tx.set(stateRef(syncId), { lockedUntil: now + LEASE_MS }, { merge: true });
  });
}

/** A state doc of a sync that is gone or revoked, and names no calendar, held only the lease: removed. */
async function releaseLease(syncId: string, owner: string, lastWriteAt: number): Promise<void> {
  await getFirestore().runTransaction(async tx => {
    const state = (await tx.get(stateRef(syncId))).data();
    if (state?.['lockOwner'] !== owner) return;
    const live = isLive((await tx.get(syncRef(syncId))).data());
    if (!live && !state['calendarId']) tx.delete(stateRef(syncId));
    else tx.set(stateRef(syncId), { lockOwner: '', lockedUntil: 0, lastWriteAt }, { merge: true });
  });
}

/**
 * Runs `fn` as the only run of this sync. Waits for a busy lease with backoff, then throws
 * `SyncBusyError`. Not reentrant: never call it, or anything that takes it, from inside `fn`.
 */
export async function withSyncLock<T>(syncId: string, fn: (lease: SyncLease) => Promise<T>, clock: LockClock = realClock): Promise<T> {
  const owner = randomUUID();
  const deadline = clock.now() + MAX_WAIT_MS;
  let taken = await takeLease(syncId, owner, clock.now());
  for (let wait = FIRST_BACKOFF_MS; !taken; wait = Math.min(wait * 2, MAX_BACKOFF_MS)) {
    const left = deadline - clock.now();
    if (left <= 0) throw new SyncBusyError();
    await clock.sleep(Math.min(wait, left));
    taken = await takeLease(syncId, owner, clock.now());
  }

  let { lastWriteAt } = taken;
  let renewedAt = clock.now();
  const lease: SyncLease = {
    pace: async () => {
      const wait = lastWriteAt + WRITE_GAP_MS - clock.now();
      // capped: another instance's clock may be ahead
      if (wait > 0) await clock.sleep(Math.min(wait, WRITE_GAP_MS));
      lastWriteAt = clock.now();
      if (lastWriteAt - renewedAt >= RENEW_MS) {
        await renewLease(syncId, owner, lastWriteAt);
        renewedAt = lastWriteAt;
      }
    },
  };
  try {
    return await fn(lease);
  } finally {
    await releaseLease(syncId, owner, lastWriteAt);
  }
}
