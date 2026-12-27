import { describe, expect, it } from 'vitest';
import { invalidStandardFields, type ContractStandardFields } from './contract-generated.util';
import { contractWizardValidations } from './contract-wizard.validations';

const valid: ContractStandardFields = { name: 'Beratungsvertrag – Muster AG', contractType: 'mandate', contractNumber: '', startDate: '20270101', endDate: '', confidentiality: 'internal' };

describe('contractWizardValidations', () => {
  it('takes valid fields, also without an end', () => {
    expect(contractWizardValidations(valid).isValid()).toBe(true);
    expect(contractWizardValidations({ ...valid, endDate: '20271231', startDate: '' }).isValid()).toBe(true);
  });

  it.each([
    ['name', { name: '' }], ['name', { name: '  ' }], ['name', { name: 'x'.repeat(101) }],
    ['contractNumber', { contractNumber: 'x'.repeat(31) }],
    ['contractType', { contractType: 'x' }], ['confidentiality', { confidentiality: 'x' }],
    ['startDate', { startDate: '2027' }], ['endDate', { endDate: '20261231' }], ['endDate', { endDate: '20270230' }],
  ])('refuses %s %o like the server', (field, change) => {
    const model = { ...valid, ...change } as ContractStandardFields;
    expect(contractWizardValidations(model).hasErrors(field)).toBe(true);
    expect(invalidStandardFields(model)).toContain(field);
  });
});
