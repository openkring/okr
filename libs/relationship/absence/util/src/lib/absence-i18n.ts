import { Signal } from '@angular/core';

/** The Abwesenheit strings live in this lib's scope: `src/i18n/*.json` is served as `assets/i18n/relationship/absence/util/<lang>.json`. */
const PFX = '@relationship/absence/util.';

export const ABSENCE_I18N_KEYS = {} satisfies Record<string, string>;

export type AbsenceI18n = { [K in keyof typeof ABSENCE_I18N_KEYS]: Signal<string> };

/** Vest messages of the absence suite: scoped keys, resolved by okr-error-note. */
export const ABSENCE_VALIDATION_KEYS = {
  fromDate_required:      PFX + 'validation.fromDate_required',
  toDate_required:        PFX + 'validation.toDate_required',
  toDate_before_fromDate: PFX + 'validation.toDate_before_fromDate',
  toDate_past:            PFX + 'validation.toDate_past',
} as const;
