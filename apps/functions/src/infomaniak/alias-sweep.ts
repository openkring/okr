// Nightly pass over every managed responsibility alias (spec 1.186): delegate windows open and close overnight and
// favourite addresses change without touching the responsibility. Sequential (Infomaniak allows 60 requests/minute).
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { AppConfigCollection, MailAliasCollection, ResponsibilityCollection, ResponsibilityModel } from '@okr/shared-models';
import { DateFormat, getTodayStr } from '@okr/shared-util-core';
import { stepCompleted, syncPlan } from './alias-scope';
import { firestoreAliasStore, syncResponsibilityAlias } from './alias-sync';
import { firestoreTargetReader } from './alias-targets';
import { createInfomaniakClient, describeError, infomaniakApiToken, InfomaniakError } from './infomaniak-client';

export const SWEEP_BUDGET_MS = 120_000;

export interface TenantMail { mailHostingId: string; emailDomain: string }

/** The part of a `mailAliases` row the sweep needs. */
export interface AliasRow { okey: string; tenants: string[]; state: string }

const RESPONSIBILITY_PREFIX = 'responsibility.';

/** What the sweep needs from the outside; the default talks to Firestore and Infomaniak. */
export interface SweepIo {
  responsibilities(): Promise<ResponsibilityModel[]>;
  /** Alias rows of responsibilities that are not `disabled`: a redirection may still exist for them. */
  aliasRows(): Promise<AliasRow[]>;
  responsibility(okey: string): Promise<ResponsibilityModel | undefined>;
  tenantMail(tenantId: string): Promise<TenantMail | undefined>;
  /** The row the sync wrote or kept; a later step of the same plan runs only after `stepCompleted`. */
  sync(r: ResponsibilityModel, mail: TenantMail, now: Date): Promise<{ state?: string; providerId?: string } | undefined>;
  clock(): number;
}

function defaultIo(): SweepIo {
  const db = getFirestore();
  const client = createInfomaniakClient(infomaniakApiToken.value());
  const reader = firestoreTargetReader(db);
  const store = firestoreAliasStore(db);
  return {
    async responsibilities() {
      const snap = await db.collection(ResponsibilityCollection).where('hasManagedAlias', '==', true).get();
      return snap.docs.map((d) => Object.assign(new ResponsibilityModel(''), d.data(), { okey: d.id }));
    },
    async aliasRows() {
      // the store always writes `state`, so `!=` misses no row; single-field inequality, no composite index; the responsibility prefix is filtered here
      const snap = await db.collection(MailAliasCollection).where('state', '!=', 'disabled').get();
      return snap.docs
        .filter((d) => String(d.data()['sourceKey'] ?? '').startsWith(RESPONSIBILITY_PREFIX))
        .map((d) => ({ okey: String(d.data()['sourceKey']).slice(RESPONSIBILITY_PREFIX.length), tenants: (d.data()['tenants'] ?? []) as string[], state: String(d.data()['state'] ?? '') }));
    },
    async responsibility(okey) {
      const data = (await db.collection(ResponsibilityCollection).doc(okey).get()).data();
      return data ? Object.assign(new ResponsibilityModel(''), data, { okey }) : undefined;
    },
    async tenantMail(tenantId) {
      const data = (await db.collection(AppConfigCollection).doc(tenantId).get()).data();
      const mailHostingId = String(data?.['mailHostingId'] ?? '');
      return mailHostingId ? { mailHostingId, emailDomain: String(data?.['emailDomain'] ?? '') } : undefined;
    },
    sync: (r, mail, now) => syncResponsibilityAlias({
      client, reader, store, ...mail, today: getTodayStr(DateFormat.StoreDate), now: now.toISOString(),
    }, r),
    clock: () => Date.now(),
  };
}

export async function runMailAliasSweep(now: Date, io: SweepIo = defaultIo()): Promise<void> {
  const started = io.clock();
  const mailByTenant = new Map<string, TenantMail | undefined>();
  const rows = await io.aliasRows();
  const tracked = new Set(rows.map((x) => x.okey));
  const rowByOkey = new Map(rows.map((x) => [x.okey, x]));
  // an archived or multi-tenant responsibility without a live alias row has nothing to switch off
  const managed = (await io.responsibilities()).filter((r) => (!r.isArchived && r.tenants.length === 1) || tracked.has(r.okey));
  const covered = new Set(managed.map((r) => r.okey));

  // aliases whose responsibility is no longer managed (toggle off, deleted) still have a redirection to remove
  const items: (() => Promise<ResponsibilityModel>)[] = managed.map((r) => async () => r);
  for (const row of rows.filter((x) => !covered.has(x.okey))) {
    items.push(async () => (await io.responsibility(row.okey))
      ?? Object.assign(new ResponsibilityModel(row.tenants[0] ?? ''), { okey: row.okey, tenants: [...row.tenants], isArchived: true, hasManagedAlias: false }));
  }

  let synced = 0;
  let failed = 0;
  for (const load of items) {
    if (io.clock() - started > SWEEP_BUDGET_MS) {
      logger.warn(`mailAliasSweep: time budget used up after ${synced} responsibilities, the rest waits for tomorrow`);
      return;
    }
    let r: ResponsibilityModel | undefined;
    try {
      r = await load();
      const steps = syncPlan(r, rowByOkey.get(r.okey));
      let stopped = false;
      for (const [i, step] of steps.entries()) {
        let mail: TenantMail | undefined = { mailHostingId: '', emailDomain: '' };
        if (step.mailTenant) {
          if (!mailByTenant.has(step.mailTenant)) mailByTenant.set(step.mailTenant, await io.tenantMail(step.mailTenant));
          mail = mailByTenant.get(step.mailTenant);
        }
        const row = mail ? await io.sync(step.responsibility, mail, now) : undefined;
        if (i < steps.length - 1 && !stepCompleted(row)) {
          logger.warn(`mailAliasSweep: the old alias of responsibility ${r.okey} could not be removed yet, its new alias waits`);
          stopped = true;
          break;
        }
      }
      if (stopped) continue;
      synced++;
    } catch (e) {
      if (e instanceof InfomaniakError && e.retryable) {
        logger.warn(`mailAliasSweep: stopped at responsibility ${r?.okey ?? '?'}, the provider asked to slow down (${e.status})`);
        return;
      }
      failed++;
      // no addresses in the log: the key and the error kind only
      logger.error(`mailAliasSweep: responsibility ${r?.okey ?? '?'} failed`, { error: describeError(e) });
    }
  }
  logger.info(`mailAliasSweep: ${synced} synced, ${failed} failed`);
}
