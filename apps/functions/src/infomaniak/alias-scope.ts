// A responsibility belongs to exactly one tenant for the mail alias: `tenants[0]` must never pick the mail hosting,
// because the Firestore rules let a privileged user of tenant A write `tenants: ['B', 'A']` (spec 1.186, R10).
import { logger } from 'firebase-functions/v2';
import { ResponsibilityModel } from '@okr/shared-models';

export interface SyncScope {
  /** What to sync: `r` itself, or an archived stand-in so the engine removes any redirection and disables the row. */
  responsibility: ResponsibilityModel;
  /** The tenant whose `app-config` names the mail hosting; undefined means no provider call is possible. */
  mailTenant: string | undefined;
}

/**
 * `row` is the existing `mailAliases` row of the responsibility. For a responsibility that does not have exactly one
 * tenant, the mail tenant comes only from a row with exactly one tenant (a row created legitimately has one), and the
 * stand-in carries that tenant so the row stays consistent.
 */
export function syncScope(r: ResponsibilityModel, row: { tenants: string[] } | undefined): SyncScope {
  if (r.tenants.length === 1) return { responsibility: r, mailTenant: r.tenants[0] };
  logger.warn(`mail alias: responsibility ${r.okey} does not have exactly one tenant, its alias is switched off`);
  const rowTenant = row?.tenants.length === 1 ? row.tenants[0] : undefined;
  const standIn = Object.assign(Object.create(ResponsibilityModel.prototype) as ResponsibilityModel, r, {
    tenants: rowTenant ? [rowTenant] : [...r.tenants], isArchived: true, hasManagedAlias: false,
  });
  return { responsibility: standIn, mailTenant: rowTenant };
}
