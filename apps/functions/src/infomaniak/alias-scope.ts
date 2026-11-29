// A responsibility belongs to exactly one tenant for the mail alias: `tenants[0]` must never pick the mail hosting,
// because the Firestore rules let a privileged user of tenant A write `tenants: ['B', 'A']` (spec 1.186, R10, R11).
import { logger } from 'firebase-functions/v2';
import { ResponsibilityModel } from '@okr/shared-models';

export interface SyncStep {
  /** What to sync: the responsibility itself, or an archived stand-in so the engine removes any redirection. */
  responsibility: ResponsibilityModel;
  /** The tenant whose `app-config` names the mail hosting; undefined means no provider call is possible. */
  mailTenant: string | undefined;
}

const standIn = (r: ResponsibilityModel, tenants: string[]): ResponsibilityModel =>
  Object.assign(Object.create(ResponsibilityModel.prototype) as ResponsibilityModel, r, { tenants, isArchived: true, hasManagedAlias: false });

/**
 * The syncs to run, in order, for `r` given its existing `mailAliases` row (a legitimately created row has exactly one
 * tenant, and that tenant owns the redirection).
 * - one tenant, no row or the row has the same tenant: sync `r` as is;
 * - one tenant, the row belongs to another tenant: first an archived stand-in under the ROW's tenant (deletes the old
 *   redirection at the right hosting), then `r` under its own tenant (R11);
 * - the row has no single tenant: only a stand-in without mail hosting (no provider call), `r` waits for a repaired row;
 * - several tenants: only an archived stand-in, mail tenant taken from a single-tenant row (R10).
 */
export function syncPlan(r: ResponsibilityModel, row: { tenants: string[] } | undefined): SyncStep[] {
  // never had an alias and does not want one: nothing to sync, nothing to warn about
  if (!r.hasManagedAlias && !row) return [];
  const rowTenant = row?.tenants.length === 1 ? row.tenants[0] : undefined;
  if (r.tenants.length === 1) {
    if (!row || rowTenant === r.tenants[0]) return [{ responsibility: r, mailTenant: r.tenants[0] }];
    if (rowTenant) {
      logger.warn(`mail alias: responsibility ${r.okey} moved to another tenant, its old alias is removed first`);
      return [{ responsibility: standIn(r, [rowTenant]), mailTenant: rowTenant }, { responsibility: r, mailTenant: r.tenants[0] }];
    }
    logger.warn(`mail alias: alias row of responsibility ${r.okey} does not have exactly one tenant, it needs repair`);
    return [{ responsibility: standIn(r, [...(row?.tenants ?? [])]), mailTenant: undefined }];
  }
  logger.warn(`mail alias: responsibility ${r.okey} does not have exactly one tenant, its alias is switched off`);
  return [{ responsibility: standIn(r, rowTenant ? [rowTenant] : [...r.tenants]), mailTenant: rowTenant }];
}

/** A later step may run only when the previous one left the alias removed: `disabled` and no providerId. */
export const stepCompleted = (row: { state?: string; providerId?: string } | undefined): boolean =>
  row?.state === 'disabled' && row.providerId === '';
