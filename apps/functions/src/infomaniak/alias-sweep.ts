// Nightly pass over every managed responsibility alias (spec 1.186): delegate windows open and close overnight and
// favourite addresses change without touching the responsibility. Sequential (Infomaniak allows 60 requests/minute).
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { AppConfigCollection, ResponsibilityCollection, ResponsibilityModel } from '@okr/shared-models';
import { DateFormat, getTodayStr } from '@okr/shared-util-core';
import { firestoreAliasStore, syncResponsibilityAlias } from './alias-sync';
import { firestoreTargetReader } from './alias-targets';
import { createInfomaniakClient, describeError, infomaniakApiToken, InfomaniakError } from './infomaniak-client';

export const SWEEP_BUDGET_MS = 120_000;

export interface TenantMail { mailHostingId: string; emailDomain: string }

/** What the sweep needs from the outside; the default talks to Firestore and Infomaniak. */
export interface SweepIo {
  responsibilities(): Promise<ResponsibilityModel[]>;
  tenantMail(tenantId: string): Promise<TenantMail | undefined>;
  sync(r: ResponsibilityModel, mail: TenantMail, now: Date): Promise<unknown>;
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
  let synced = 0;
  let failed = 0;
  for (const r of await io.responsibilities()) {
    if (io.clock() - started > SWEEP_BUDGET_MS) {
      logger.warn(`mailAliasSweep: time budget used up after ${synced} responsibilities, the rest waits for tomorrow`);
      return;
    }
    const tenantId = r.tenants[0] ?? '';
    if (!mailByTenant.has(tenantId)) mailByTenant.set(tenantId, await io.tenantMail(tenantId));
    const mail = mailByTenant.get(tenantId);
    if (!mail) continue;
    try {
      await io.sync(r, mail, now);
      synced++;
    } catch (e) {
      if (e instanceof InfomaniakError && e.retryable) {
        logger.warn(`mailAliasSweep: stopped at responsibility ${r.okey}, the provider asked to slow down (${e.status})`);
        return;
      }
      failed++;
      // no addresses in the log: the key and the error kind only
      logger.error(`mailAliasSweep: responsibility ${r.okey} failed`, { error: describeError(e) });
    }
  }
  logger.info(`mailAliasSweep: ${synced} synced, ${failed} failed`);
}
