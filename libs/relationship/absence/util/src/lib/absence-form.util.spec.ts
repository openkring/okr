import { describe, expect, it } from 'vitest';

import { AbsenceModel } from '@okr/shared-models';

import { AbsenceFormModel, applyAbsenceForm, toAbsenceForm } from './absence-form.util';

const stored: AbsenceModel = {
  ...new AbsenceModel('scs'), okey: 'a1', personKey: 'p1', createdByKey: 'p2', fromDate: '20270102', toDate: '20270114', reason: 'Ferien',
};
const form: AbsenceFormModel = { fromDate: '20270103', toDate: '20270115', reason: 'Kur', declineEvents: false };

describe('toAbsenceForm', () => {
  it('takes dates and reason and starts with the checkbox unticked', () => {
    expect(toAbsenceForm(stored)).toEqual({ fromDate: '20270102', toDate: '20270114', reason: 'Ferien', declineEvents: false });
  });
});

describe('applyAbsenceForm', () => {
  it('takes over the dates on a new object', () => {
    const result = applyAbsenceForm(stored, form);
    expect(result).not.toBe(stored);
    expect([result.fromDate, result.toDate, result.reason]).toEqual(['20270103', '20270115', 'Kur']);
    expect(stored.fromDate).toBe('20270102');
  });

  it('saves a blank reason as the default and trims the rest', () => {
    expect(applyAbsenceForm(stored, { ...form, reason: '   ' }).reason).toBe('Abwesend');
    expect(applyAbsenceForm(stored, { ...form, reason: ' Ferien ' }).reason).toBe('Ferien');
  });

  it('never stores the checkbox and never changes person, tenant or creator', () => {
    const result = applyAbsenceForm(stored, { ...form, declineEvents: true });
    expect('declineEvents' in result).toBe(false);
    expect([result.personKey, result.tenants, result.createdByKey]).toEqual([stored.personKey, stored.tenants, stored.createdByKey]);
  });
});
