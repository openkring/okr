import { Signal } from '@angular/core';

const PFX = '@comment/feature.report.';

/** «Melden» on user content outside the chat: comments, album pictures, marketplace listings. */
export const REPORT_I18N_KEYS = {
  action:      PFX + 'action',
  header:      PFX + 'header',
  placeholder: PFX + 'placeholder',
  from:        PFX + 'from',
  reason:      PFX + 'reason',
  comment:     PFX + 'comment',
  picture:     PFX + 'picture',
  listing:     PFX + 'listing',
  conf:        PFX + 'conf',
  noChannel:   PFX + 'noChannel',
  error:       PFX + 'error',
} satisfies Record<string, string>;

export type ReportI18n = { [K in keyof typeof REPORT_I18N_KEYS]: Signal<string> };
