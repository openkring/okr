import { Signal } from '@angular/core';

const PFX = '@cms/section/feature.';

/** What a reader sees while an embedded page loads or when it does not appear. Only the iframe section needs these texts. */
export const IFRAME_SECTION_I18N_KEYS = {
  loading:         PFX + 'iframe.load.loading',
  timeout_title:   PFX + 'iframe.load.timeout.title',
  timeout_text:    PFX + 'iframe.load.timeout.text',
  offline_title:   PFX + 'iframe.load.offline.title',
  offline_text:    PFX + 'iframe.load.offline.text',
  refused_title:   PFX + 'iframe.load.refused.title',
  refused_text:    PFX + 'iframe.load.refused.text',
  blocked_title:   PFX + 'iframe.load.blocked.title',
  blocked_text:    PFX + 'iframe.load.blocked.text',
  external_title:  PFX + 'iframe.load.external.title',
  external_text:   PFX + 'iframe.load.external.text',
  website:         PFX + 'iframe.load.website',
  since:           PFX + 'iframe.load.since',
  retry:           PFX + 'iframe.load.retry',
  open:            PFX + 'iframe.load.open',
} satisfies Record<string, string>;

export type IframeSectionI18n = { [K in keyof typeof IFRAME_SECTION_I18N_KEYS]: Signal<string> };
