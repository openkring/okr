import type { Type } from '@angular/core';

import type { FeaturePicker } from './feature-picker';
import type { OperatorSettingsPage } from './operator-settings.page';
import type { TenantSettingsPage } from './tenant-settings.page';

/**
 * Loaders for the control-plane pages (lazy-loading skill, rule 3). Every app imports this barrel statically for
 * `isFeatureEnabledGuard`, so `import('@okr/tenant-feature')` would load nothing lazily.
 */
export async function loadFeaturePicker(): Promise<Type<FeaturePicker>> {
  return (await import('./feature-picker')).FeaturePicker;
}

export async function loadTenantSettingsPage(): Promise<Type<TenantSettingsPage>> {
  return (await import('./tenant-settings.page')).TenantSettingsPage;
}

export async function loadOperatorSettingsPage(): Promise<Type<OperatorSettingsPage>> {
  return (await import('./operator-settings.page')).OperatorSettingsPage;
}
