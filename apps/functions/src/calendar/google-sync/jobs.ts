// apps/functions/src/calendar/google-sync/jobs.ts
//
// The scheduled side of the calendar sync (spec 1.244). Nightly: end the connections that may no longer exist
// and bring every other calendar up to date — this is what repairs a change the triggers missed. Half-hourly:
// run the syncs in 'error' again. Both go member by member, the longest unsynced first, within a time budget.
//
// The schedulers bind CALSYNC_SECRETS.

import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { AppConfigCollection, CalEventModel, CalendarSyncCollection, CalendarSyncModel, PersonCollection, UserCollection } from '@okr/shared-models';

import { disconnectSync } from './callable';
import { realPushDeps, syncAll } from './push';
import { loadTenantEvents, loadViewEvents } from './select';
import type { SyncContext } from './select.logic';

const FEATURE_BLOCK = 'calendarsync';
/** No new member is started after this much of a run. */
export const NIGHTLY_BUDGET_MS = 90_000;
export const RETRY_BUDGET_MS = 60_000;

type LoadEvents = (ctx: SyncContext) => Promise<CalEventModel[]>;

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
function sharedEvents(): LoadEvents {
  const cache = new Map<string, Promise<CalEventModel[]>>();
  return async ctx => {
    const key = `${ctx.tenantId}|${ctx.from}|${ctx.to}`;
    let events = cache.get(key);
    if (!events) cache.set(key, events = loadTenantEvents(ctx.tenantId, ctx.from, ctx.to));
    return loadViewEvents(ctx, await events);
  };
}

/** Whether a sync may still exist: the club has the block, and user and person are there and in the club. */
function eligibility(): (sync: CalendarSyncModel) => Promise<boolean> {
  const blocks = new Map<string, boolean>();
  const read = async (collection: string, id: string) => (await getFirestore().collection(collection).doc(id).get()).data();
  return async sync => {
    const [tenantId] = sync.tenants;
    let enabled = blocks.get(tenantId);
    if (enabled === undefined) {
      const features: unknown = (await read(AppConfigCollection, tenantId))?.['enabledFeatures'];
      blocks.set(tenantId, enabled = Array.isArray(features) && features.includes(FEATURE_BLOCK));
    }
    if (!enabled || !sync.personKey) return false;
    // the sync's id is '<uid>_<tenantId>'
    const uid = sync.okey.slice(0, -(tenantId.length + 1));
    const [user, person] = await Promise.all([read(UserCollection, uid), read(PersonCollection, sync.personKey)]);
    if (!user || user['isArchived'] === true || !((user['tenants'] ?? []) as string[]).includes(tenantId)) return false;
    return !!person && person['isArchived'] !== true;
  };
}

const oldestFirst = (docs: { id: string; data(): unknown }[]): CalendarSyncModel[] =>
  docs
    .map(d => ({ ...(d.data() as CalendarSyncModel), okey: d.id }))
    .sort((a, b) => (a.syncedAt ?? '').localeCompare(b.syncedAt ?? ''));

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
      // the name only: push.ts has logged the detail, and content never goes to the log
      logger.warn(`${job}: one sync failed`, { syncId: sync.okey, error: err instanceof Error ? err.name : 'unknown' });
    }
  }
  if (done < syncs.length) logger.warn(`${job}: time budget used up`, { done, left: syncs.length - done });
}

export async function runCalendarSyncNightly(_now: Date, deps: JobDeps = realJobDeps): Promise<void> {
  const { docs } = await getFirestore().collection(CalendarSyncCollection).get();
  const mayExist = eligibility();
  const events = sharedEvents();
  await eachSync('calendarSync', oldestFirst(docs), NIGHTLY_BUDGET_MS, deps, async sync => {
    if (await mayExist(sync)) await deps.syncAll(sync.okey, events);
    else await deps.disconnectSync(sync.okey, sync.accountEmail);
  });
}

export async function runCalendarSyncRetry(_now: Date, deps: JobDeps = realJobDeps): Promise<void> {
  const { docs } = await getFirestore().collection(CalendarSyncCollection).where('state', '==', 'error').get();
  if (docs.length === 0) return;
  const mayExist = eligibility();
  const events = sharedEvents();
  await eachSync('calendarSyncRetry', oldestFirst(docs), RETRY_BUDGET_MS, deps, async sync => {
    // ending a connection is the nightly run's work; until then nothing more is written for it
    if (await mayExist(sync)) await deps.syncAll(sync.okey, events);
  });
}
