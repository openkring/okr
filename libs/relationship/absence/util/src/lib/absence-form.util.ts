import { AbsenceModel, DEFAULT_ABSENCE_REASON } from '@okr/shared-models';

/** What the edit modal shows. `declineEvents` is an action on save, never a stored field. */
export interface AbsenceFormModel {
  fromDate: string;
  toDate: string;
  reason: string;
  declineEvents: boolean;
}

export function toAbsenceForm(absence: AbsenceModel): AbsenceFormModel {
  return {
    fromDate: absence.fromDate ?? '',
    toDate: absence.toDate ?? '',
    reason: absence.reason ?? DEFAULT_ABSENCE_REASON,
    declineEvents: false,
  };
}

/** A new model with the form's dates and reason; a blank reason becomes the default. */
export function applyAbsenceForm(absence: AbsenceModel, form: AbsenceFormModel): AbsenceModel {
  return {
    ...absence,
    fromDate: form.fromDate,
    toDate: form.toDate,
    reason: form.reason.trim() || DEFAULT_ABSENCE_REASON,
  };
}
