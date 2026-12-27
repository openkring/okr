// apps/functions/src/calendar/google-sync/jobs.ts
//
// The scheduled side of the calendar sync (spec 1.244). Nightly: end the connections that may no longer exist
// and bring every other calendar up to date — this is what repairs a change the triggers missed. Half-hourly:
// run the syncs in 'error' or with a `pending` change again. Both go member by member, the longest without a full run first, within a time
// budget. Ending connections comes first, with a budget of its own.
//
// The schedulers bind CALSYNC_SECRETS.

import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { CalEventModel, CalendarSyncCollection, CalendarSyncModel } from '@okr/shared-models';

import { disconnectSync } from './callable';
import { eligibility } from './eligibility';
import { realPushDeps, syncAll } from './push';
import { loadTenantEvents, loadViewEvents } from './select';
import type { SyncContext } from './select.logic';
import { readLastFullRun, readPendingSyncIds, readSync } from './store';

/** No new member is started after this much of a run. */
export const NIGHTLY_BUDGET_MS = 90_000;
export const RETRY_BUDGET_MS = 60_000;
/** Nightly, the time spent ending connections; what is left waits for the next night. */
export const DISCONNECT_BUDGET_MS = 60_000;

/** `since`: no event it returns was loaded before this. */
type LoadEvents = ((ctx: SyncContext) => Promise<CalEventModel[]>) & { since?: number };

export interface JobDeps {
  nowMs(): number;
  syncAll(syncId: string, loadEvents: LoadEvents): Promise<unknown>;
  disconnectSync(syncId: string, accountEmail: string): Promise<void>;
}

const realJobDeps: JobDeps = {
  nowMs: () => Date.now(),
  syncAll: (syncId, loadEvents) => syncAll(syncId, realPushDeps, loadEvents),
  disconnectSync: (syncId, accountEmail) => disconnectSync(syncId, accountEmail),
};

/** One load per tenant and window serves all its members. */
function sharedEvents(since: number): LoadEvents {
  const cache = new Map<string, Promise<CalEventModel[]>>();
  const load = async (ctx: SyncContext) => {
    const key = `${ctx.tenantId}|${ctx.from}|${ctx.to}`;
    let events = cache.get(key);
    if (!events) cache.set(key, events = loadTenantEvents(ctx.tenantId, ctx.from, ctx.to));
    return loadViewEvents(ctx, await events);
  };
  return Object.assign(load, { since });
}

/** The longest without a full run first, never-run before all. */
async function byLastFullRun(syncs: CalendarSyncModel[]): Promise<CalendarSyncModel[]> {
  const runs = await Promise.all(syncs.map(async sync => ({ sync, at: await readLastFullRun(sync.okey) })));
  return runs.sort((a, b) => a.at - b.at).map(r => r.sync);
}

const toSync = (d: { id: string; data(): unknown }): CalendarSyncModel => ({ ...(d.data() as CalendarSyncModel), okey: d.id });

const warn = (job: string, syncId: string, err: unknown): void => {
  // the name only: push.ts has logged the detail, and content never goes to the log
  logger.warn(`${job}: one sync failed`, { syncId, error: err instanceof Error ? err.name : 'unknown' });
};

/** Runs `work` for one member after the other until the budget is used up; a failure stops nobody else. */
async function eachSync(
  job: string, syncs: CalendarSyncModel[], budgetMs: number, deps: JobDeps, work: (sync: CalendarSyncModel) => Promise<unknown>,
): Promise<void> {
  const start = deps.nowMs();
  let done = 0;
  for (const sync of syncs) {
    if (deps.nowMs() - start >= budgetMs) break;
    done++;
    try {
      await work(sync);
    } catch (err) {
      warn(job, sync.okey, err);
    }
  }
  if (done < syncs.length) logger.warn(`${job}: time budget used up`, { done, left: syncs.length - done });
}

export async function runCalendarSyncNightly(_now: Date, deps: JobDeps = realJobDeps): Promise<void> {
  const { docs } = await getFirestore().collection(CalendarSyncCollection).get();
  const mayExist = eligibility();
  // first the connections that have to end, on their own budget: they never cost the sync runs theirs
  const eligible: CalendarSyncModel[] = [];
  let disconnecting = 0;
  for (const sync of docs.map(toSync)) {
    try {
      if (await mayExist(sync)) eligible.push(sync);
      else if (disconnecting < DISCONNECT_BUDGET_MS) {
        const start = deps.nowMs();
        try {
          await deps.disconnectSync(sync.okey, sync.accountEmail);
        } finally {
          disconnecting += deps.nowMs() - start;
        }
      }
    } catch (err) {
      warn('calendarSync', sync.okey, err);
    }
  }
  const events = sharedEvents(deps.nowMs());
  await eachSync('calendarSync', await byLastFullRun(eligible), NIGHTLY_BUDGET_MS, deps, sync => deps.syncAll(sync.okey, events));
}

export async function runCalendarSyncRetry(_now: Date, deps: JobDeps = realJobDeps): Promise<void> {
  const { docs } = await getFirestore().collection(CalendarSyncCollection).where('state', '==', 'error').get();
  const syncs = new Map(docs.map(toSync).map(sync => [sync.okey, sync]));
  for (const syncId of await readPendingSyncIds()) {
    if (syncs.has(syncId)) continue;
    const sync = await readSync(syncId);
    if (sync && sync.state !== 'revoked') syncs.set(syncId, sync);
  }
  if (syncs.size === 0) return;
  const mayExist = eligibility();
  const events = sharedEvents(deps.nowMs());
  await eachSync('calendarSyncRetry', await byLastFullRun([...syncs.values()]), RETRY_BUDGET_MS, deps, async sync => {
    // ending a connection is the nightly run's work; until then nothing more is written for it
    if (await mayExist(sync)) await deps.syncAll(sync.okey, events);
  });
}
