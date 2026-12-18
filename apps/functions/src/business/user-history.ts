// apps/functions/src/business/user-history.ts
import { HttpsError } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';

import { MeteringRecordCollection, ProspectCollection } from '@okr/shared-models';
import type { ProspectModel } from '@okr/shared-models';
import { liveTenant } from '@okr/business-prospect-util';
import type { UserHistory } from '@okr/business-prospect-util';

import { tenantLinks } from '../calendar/deliver';
import { loadAdminCaller } from '../marketing/caller';
import { PLATFORM_TENANT, REGION, nowStamp } from './shared';
import { mergeSources, monthRange, totalsByMonth } from './user-history.logic';
import type { TenantMonthValue } from './user-history.logic';

import { onSecureCall } from '../_shared/secure-call';
const MONTHS = 24;

/**
 * The "total users per month" chart of the CRM (platform tenant only): the users of every tenant,
 * from the billing runs (`subscriptions/{t}/billing-runs/{yyyyMM}`) and the partner metering records,
 * plus the tenants that went live (the `live` milestone of a prospect), with their name and logo.
 */
export const prospectUserHistory = onSecureCall('prospectUserHistory',
  { region: REGION },
  async (request): Promise<UserHistory> => {
    const caller = await loadAdminCaller(request);
    if (caller.tenantId !== PLATFORM_TENANT) throw new HttpsError('permission-denied', 'Nur für Admins von Kring.');

    const db = getFirestore();
    const months = monthRange(nowStamp().slice(0, 6), MONTHS);
    const start = months[0];

    const [runs, records, prospects] = await Promise.all([
      db.collectionGroup('billing-runs').get(),
      db.collection(MeteringRecordCollection).where('period', '>=', start).get(),
      db.collection(ProspectCollection).where('tenants', 'array-contains', PLATFORM_TENANT).get(),
    ]);

    const billing: TenantMonthValue[] = [];
    for (const d of runs.docs) {
      // only `subscriptions/{tenantId}/billing-runs/*`; a failed run has no measurement
      const tenantId = d.ref.parent.parent?.id;
      const m = d.data()['measurement'] as { period?: unknown; totalUsers?: unknown } | undefined;
      if (!tenantId || !m || typeof m.period !== 'string' || typeof m.totalUsers !== 'number') continue;
      if (m.period >= start) billing.push({ tenantId, period: m.period, totalUsers: m.totalUsers });
    }
    const metering: TenantMonthValue[] = [];
    for (const d of records.docs) {
      const r = d.data();
      if (typeof r['tenantId'] === 'string' && typeof r['period'] === 'string' && typeof r['totalUsers'] === 'number') {
        metering.push({ tenantId: r['tenantId'], period: r['period'], totalUsers: r['totalUsers'] });
      }
    }

    const live: UserHistory['live'] = [];
    for (const d of prospects.docs) {
      const l = liveTenant({ ...(d.data() as ProspectModel), okey: d.id });
      if (!l) continue;
      const links = await tenantLinks(l.tenantId);
      live.push({ tenantId: l.tenantId, month: l.doneDate.slice(0, 6), name: links.appName, logoUrl: links.logoUrl });
    }
    live.sort((a, b) => a.month.localeCompare(b.month));

    return { months, totals: totalsByMonth(mergeSources(billing, metering), months), live };
  },
);
