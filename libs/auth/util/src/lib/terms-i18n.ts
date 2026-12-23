const PFX = '@auth/feature.';

/*
 * In a file of its own: the terms gate runs at startup, and esbuild ships a whole module.
 */
export const TERMS_I18N_KEYS = {
  legal_privacy: PFX + 'legal.privacy',
  legal_terms:   PFX + 'legal.terms',
  legal_imprint: PFX + 'legal.imprint',
  terms_title:   PFX + 'terms.title',
  terms_intro:   PFX + 'terms.intro',
  terms_rules:   PFX + 'terms.rules',
  terms_accept:  PFX + 'terms.accept',
  terms_decline: PFX + 'terms.decline',
  terms_error:   PFX + 'terms.error',
};
