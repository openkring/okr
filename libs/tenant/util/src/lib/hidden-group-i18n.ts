const PFX = '@tenant/util.';

/**
 * The names of the hidden groups FeatureStore creates. In a file of their own, not in
 * feature-picker-i18n.ts (which spreads them in): esbuild splits by module, so FeatureStore —
 * loaded at startup — would otherwise pull the whole picker key map into the boot bundle.
 */
export const HIDDEN_GROUP_NAME_I18N_KEYS = {
  hidden_all_name: PFX + 'picker.hidden_all_name',
  hidden_support_name: PFX + 'picker.hidden_support_name',
} as const;
