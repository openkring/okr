import { AppConfig, GroupModel, OrgModel } from '@okr/shared-models';
import { getBootLogoPath, notificationSettingsOf } from '@okr/shared-util-core';

/** The config of the tenant: the stored document over the class defaults. `loaded` is undefined until it is here. */
export function appConfigFrom(tenantId: string, loaded: AppConfig | undefined): AppConfig {
  // Until the config is here, the class default logo is a guessed file name that does not exist for most
  // tenants: the boot splash showed an empty image. Only the generated raster has a fixed name.
  if (!loaded) return Object.assign(new AppConfig(tenantId), { logoUrl: getBootLogoPath(tenantId) });
  // Read from the document, not from the merge: the class default `notifications` would hide the old
  // delivery fields of a tenant that has no `notifications` yet (spec 1.241).
  return Object.assign(new AppConfig(tenantId), loaded, { notifications: notificationSettingsOf(loaded) });
}

/**
 * The org a tenant works with by default: `app-config.ownerOrgId`. It need not carry the tenant's id (bka, bkg and
 * kring share one org). When the field names a group or nothing known, the org with the tenant's id is taken.
 */
export function defaultOrgOf(orgs: Map<string, OrgModel>, ownerOrgId: string | undefined, tenantId: string): OrgModel | undefined {
  return orgs.get(ownerOrgId ?? '') ?? orgs.get(tenantId);
}

/** The group a tenant's new members join by default, when `app-config.ownerOrgId` names a group instead of an org (sc7). */
export function defaultGroupOf(
  orgs: Map<string, OrgModel>, groups: Map<string, GroupModel>, ownerOrgId: string | undefined
): GroupModel | undefined {
  return ownerOrgId && !orgs.has(ownerOrgId) ? groups.get(ownerOrgId) : undefined;
}
