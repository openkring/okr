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
  for_person:       PFX + 'for_person',
  date_placeholder: PFX + 'date_placeholder',
  reason_note:      PFX + 'reason_note',
  decline:          PFX + 'decline',
  empty:            PFX + 'empty',
  past:             PFX + 'past',
  delete_confirm:   PFX + 'delete_confirm',
  delete_confirm_person: PFX + 'delete_confirm_person',
  delete_conf:      PFX + 'delete_conf',
  delete_error:     PFX + 'delete_error',
  save_offline:     PFX + 'save_offline',
  save_error:       PFX + 'save_error',
  // declining one's own events on save: the preview, then the result
  preview_title:           PFX + 'preview_title',
  preview_title_one:       PFX + 'preview_title_one',
  preview_title_none:      PFX + 'preview_title_none',
  preview_open:            PFX + 'preview_open',
  preview_locked:          PFX + 'preview_locked',
  preview_organising:      PFX + 'preview_organising',
  preview_organising_hint: PFX + 'preview_organising_hint',
  preview_decline:         PFX + 'preview_decline',
  preview_save_only:       PFX + 'preview_save_only',
  decline_searching:       PFX + 'decline_searching',
  decline_running:         PFX + 'decline_running',
  declined:                PFX + 'declined',
  declined_one:            PFX + 'declined_one',
  declined_none:           PFX + 'declined_none',
  decline_failed:          PFX + 'decline_failed',
  // list «Abwesenheiten»
  list_title:      PFX + 'list_title',
  list_group:      PFX + 'list_group',
  list_group_all:  PFX + 'list_group_all',
  list_date:       PFX + 'list_date',
  list_date_past:  PFX + 'list_date_past',
  list_empty:      PFX + 'list_empty',
  list_empty_date: PFX + 'list_empty_date',
  list_no_match:   PFX + 'list_no_match',
  load_failed:     PFX + 'load_failed',
  as_title:        PFX + 'as_title',
  as_details:      PFX + 'as_details',
  ok:               '@ok',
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
