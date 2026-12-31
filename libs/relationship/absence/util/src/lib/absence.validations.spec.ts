import { describe, expect, it } from 'vitest';

import { AbsenceFormModel } from './absence-form.util';
import { ABSENCE_VALIDATION_KEYS as V } from './absence-i18n';
import { absenceValidations } from './absence.validations';

const TODAY = '20270103';

function form(patch: Partial<AbsenceFormModel> = {}): AbsenceFormModel {
  return { fromDate: TODAY, toDate: TODAY, reason: 'Abwesend', declineEvents: false, ...patch };
}

describe('absenceValidations', () => {
  it('accepts a single day', () => {
    expect(absenceValidations(form(), true, TODAY).isValid()).toBe(true);
  });

  it('requires both dates', () => {
    expect(absenceValidations(form({ fromDate: '' }), true, TODAY).getErrors('fromDate')).toContain(V.fromDate_required);
    expect(absenceValidations(form({ toDate: '' }), true, TODAY).getErrors('toDate')).toContain(V.toDate_required);
  });

  it('refuses a malformed date', () => {
    expect(absenceValidations(form({ toDate: '2027' }), false, TODAY).hasErrors('toDate')).toBe(true);
  });

  it('refuses toDate before fromDate', () => {
    const r = absenceValidations(form({ fromDate: '20270110', toDate: '20270109' }), true, TODAY);
    expect(r.getErrors('toDate')).toContain(V.toDate_before_fromDate);
  });

  it('refuses a new absence that ended in the past, but lets an existing one be corrected', () => {
    const past = form({ fromDate: '20270101', toDate: '20270102' });
    expect(absenceValidations(past, true, TODAY).getErrors('toDate')).toContain(V.toDate_past);
    expect(absenceValidations(past, false, TODAY).isValid()).toBe(true);
  });

  it('caps the reason at 100 characters', () => {
    expect(absenceValidations(form({ reason: 'a'.repeat(100) }), true, TODAY).isValid()).toBe(true);
    expect(absenceValidations(form({ reason: 'a'.repeat(101) }), true, TODAY).hasErrors('reason')).toBe(true);
  });
});
