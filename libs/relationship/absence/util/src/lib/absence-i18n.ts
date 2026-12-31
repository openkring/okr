import { Signal } from '@angular/core';

/** The Abwesenheit strings live in this lib's scope: `src/i18n/*.json` is served as `assets/i18n/relationship/absence/util/<lang>.json`. */
const PFX = '@relationship/absence/util.';

export const ABSENCE_I18N_KEYS = {
  away_until:    PFX + 'away_until',
  details_title: PFX + 'details_title',
  from:          PFX + 'from',
  to:            PFX + 'to',
  reason:        PFX + 'reason',
  hint_until:    PFX + 'hint_until',
  hint_period:   PFX + 'hint_period',
  // profile section «Abwesenheit» and the edit modal
  add:              PFX + 'add',
  edit:             PFX + 'edit',
  date_placeholder: PFX + 'date_placeholder',
  reason_note:      PFX + 'reason_note',
  decline:          PFX + 'decline',
  empty:            PFX + 'empty',
  past:             PFX + 'past',
  delete_confirm:   PFX + 'delete_confirm',
  delete_conf:      PFX + 'delete_conf',
  delete_error:     PFX + 'delete_error',
  save_offline:     PFX + 'save_offline',
  save_error:       PFX + 'save_error',
  cancel:           '@cancel',
  delete:           '@delete.label',
} satisfies Record<string, string>;

export type AbsenceI18n = { [K in keyof typeof ABSENCE_I18N_KEYS]: Signal<string> };

/** Vest messages of the absence suite: scoped keys, resolved by okr-error-note. */
export const ABSENCE_VALIDATION_KEYS = {
  fromDate_required:      PFX + 'validation.fromDate_required',
  toDate_required:        PFX + 'validation.toDate_required',
  toDate_before_fromDate: PFX + 'validation.toDate_before_fromDate',
  toDate_past:            PFX + 'validation.toDate_past',
} as const;
