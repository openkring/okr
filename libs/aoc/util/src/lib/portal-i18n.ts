const PFX = '@aoc/feature.';

/*
 * In a file of its own, not in aoc-i18n.ts: okr-root reads the portal button labels at startup,
 * and esbuild ships a whole module, so importing them from aoc-i18n.ts put every admin key
 * into the startup bundle.
 */
// ─── Kring portal (spec 1.179) ──────────────────────────────────────────────
export const PORTAL_I18N_KEYS = {
  portal_title:   PFX + 'portal.title',
  portal_recent:  PFX + 'portal.recent',
  portal_mine:    PFX + 'portal.mine',
  portal_listed:  PFX + 'portal.listed',
  portal_empty:   PFX + 'portal.empty',
  portal_remove:  PFX + 'portal.remove',
  portal_sign_out: PFX + 'portal.signOut',
  portal_info_title: PFX + 'portal.info.title',
  portal_info_sign_out: PFX + 'portal.info.signOut',
  portal_info_remove: PFX + 'portal.info.remove',
  portal_unknown: PFX + 'portal.unknown',
  portal_kiosk:   PFX + 'portal.kiosk',
  portal_button:  PFX + 'portal.button',
  portal_privacy: PFX + 'portal.privacy',
  portal_terms:   PFX + 'portal.terms',
  portal_imprint: PFX + 'portal.imprint',
};
