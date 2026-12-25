import { AppConfig } from '@okr/shared-models';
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
