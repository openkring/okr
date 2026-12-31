import { enforce, omitWhen, staticSuite, test } from 'vest';

import { ABSENCE_REASON_LENGTH } from '@okr/shared-models';
import { dateValidations, stringValidations } from '@okr/shared-util-core';

import { AbsenceFormModel } from './absence-form.util';
import { ABSENCE_VALIDATION_KEYS as V } from './absence-i18n';

/**
 * The absence form. `isNew`: a new absence must not end in the past, an existing one can still be corrected.
 * `today` is a StoreDate.
 */
export const absenceValidations = staticSuite((model: AbsenceFormModel, isNew: boolean, today: string) => {
  dateValidations('fromDate', model.fromDate);
  dateValidations('toDate', model.toDate);
  stringValidations('reason', model.reason, ABSENCE_REASON_LENGTH);

  test('fromDate', V.fromDate_required, () => {
    enforce(model.fromDate ?? '').isNotBlank();
  });
  test('toDate', V.toDate_required, () => {
    enforce(model.toDate ?? '').isNotBlank();
  });
  omitWhen(!model.fromDate || !model.toDate, () => {
    test('toDate', V.toDate_before_fromDate, () => {
      enforce(model.toDate >= model.fromDate).isTruthy();
    });
  });
  omitWhen(!isNew || !model.toDate, () => {
    test('toDate', V.toDate_past, () => {
      enforce(model.toDate >= today).isTruthy();
    });
  });
});
