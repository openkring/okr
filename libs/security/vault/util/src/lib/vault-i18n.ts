import { Signal } from '@angular/core';

/**
 * The scope prefix MUST mirror the lib path under `libs/` that owns the `src/i18n` files
 * (`libs/security/vault/feature/src/i18n` → `assets/i18n/security/vault/feature`), see
 * `scripts/sync-i18n-assets.mjs`. The strings live in the feature lib, the keys here in util.
 */
export const PFX = '@security/vault/feature.';

export const VAULT_I18N_KEYS = {
  title: PFX + 'title',
  lockedDiscarded: PFX + 'lockedDiscarded',
} satisfies Record<string, string>;

export type VaultI18n = { [K in keyof typeof VAULT_I18N_KEYS]: Signal<string> };
