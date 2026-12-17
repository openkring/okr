import { ContractParty } from '@okr/shared-models';
import { contractTextFromFields } from './contract-text.util';

function party(role: ContractParty['role'], name1: string, name2: string): ContractParty {
  return { role, avatar: { key: 'k', name1, name2, modelType: 'person', type: '', subType: '', label: '' } };
}

describe('contractTextFromFields', () => {
  it('states the facts in order', () => {
    expect(contractTextFromFields({
      contractType: 'lease', startDate: '20270101', endDate: '20281231', autoRenewMonths: 12,
      parties: [party('internal', '', 'Seeclub'), party('counterparty', 'Anna', 'Muster')],
      notice: { ours: { duration: 3, unit: 'months' }, theirs: undefined, to: 'yearEnd' },
      value: { amount: 120000, currency: 'CHF', periodicity: 'yearly' },
    })).toBe('Mietvertrag zwischen Seeclub und Anna Muster. Beginn 01.01.2027, Ende 31.12.2028. '
      + 'Kündigungsfrist 3 Monate auf Ende Jahr. Verlängert sich jeweils um 12 Monate. Betrag CHF 1200.00.');
  });

  it('leaves out what is unknown', () => {
    expect(contractTextFromFields({ contractType: 'other' })).toBe('Vertrag.');
    expect(contractTextFromFields({ contractType: 'loan', startDate: '20270101', endDate: '' }))
      .toBe('Darlehen. Beginn 01.01.2027, unbefristet.');
  });

  it('survives an empty or damaged old contract', () => {
    const damaged = { contractType: 'gone', parties: [undefined, { role: 'internal' }], notice: {}, value: {}, startDate: 'xx' };
    for (const c of [{}, damaged]) {
      const out = contractTextFromFields(c as never);
      expect(out).toBe('Vertrag.');
      expect(out).not.toContain('undefined');
    }
  });

  it('names several parties, a counterparty alone, and never an internal party alone or a guarantor', () => {
    expect(contractTextFromFields({
      contractType: 'loan',
      parties: [party('internal', '', 'A'), party('internal', '', 'B'), party('counterparty', '', 'C'), party('counterparty', '', 'D'), party('guarantor', '', 'G')],
    })).toBe('Darlehen zwischen A, B und C, D.');
    expect(contractTextFromFields({ contractType: 'nda', parties: [party('counterparty', 'Eva', 'Roth'), party('guarantor', '', 'G')] }))
      .toBe('Geheimhaltungsvereinbarung mit Eva Roth.');
    expect(contractTextFromFields({ contractType: 'nda', parties: [party('internal', '', 'Seeclub')] })).toBe('Geheimhaltungsvereinbarung.');
  });

  it('writes the singular for a duration of 1 and for one month of renewal', () => {
    expect(contractTextFromFields({ notice: { ours: { duration: 1, unit: 'months' }, theirs: undefined, to: 'monthEnd' }, autoRenewMonths: 1 }))
      .toBe('Vertrag. Kündigungsfrist 1 Monat auf Ende Monat. Verlängert sich jeweils um 1 Monat.');
    expect(contractTextFromFields({ notice: { ours: { duration: 1, unit: 'weeks' }, theirs: undefined, to: 'anytime' } }))
      .toBe('Vertrag. Kündigungsfrist 1 Woche auf jeden beliebigen Tag.');
    expect(contractTextFromFields({ notice: { ours: { duration: 1, unit: 'days' }, theirs: undefined, to: 'contractEnd' } }))
      .toBe('Vertrag. Kündigungsfrist 1 Tag auf das Vertragsende.');
  });

  it('writes the plural for weeks and days, and a quarter end', () => {
    expect(contractTextFromFields({ notice: { ours: { duration: 6, unit: 'weeks' }, theirs: undefined, to: 'quarterEnd' } }))
      .toBe('Vertrag. Kündigungsfrist 6 Wochen auf Ende Quartal.');
    expect(contractTextFromFields({ notice: { ours: { duration: 30, unit: 'days' }, theirs: undefined, to: 'anytime' } }))
      .toBe('Vertrag. Kündigungsfrist 30 Tage auf jeden beliebigen Tag.');
  });

  it('says nothing for a duration of 0, for theirs only, or without a renewal', () => {
    expect(contractTextFromFields({ notice: { ours: { duration: 0, unit: 'months' }, theirs: undefined, to: 'yearEnd' }, autoRenewMonths: 0 })).toBe('Vertrag.');
    expect(contractTextFromFields({ notice: { ours: undefined, theirs: { duration: 3, unit: 'months' }, to: 'yearEnd' } })).toBe('Vertrag.');
  });

  it('shows a loan principal when value is missing, in major units', () => {
    expect(contractTextFromFields({
      contractType: 'loan',
      loan: { principal: { amount: 5000050, currency: 'CHF', periodicity: 'once' } } as never,
    })).toBe('Darlehen. Betrag CHF 50000.50.');
  });

  it('prefers value over the loan principal', () => {
    expect(contractTextFromFields({
      contractType: 'loan', value: { amount: 100, currency: 'EUR', periodicity: 'once' },
      loan: { principal: { amount: 5000, currency: 'CHF', periodicity: 'once' } } as never,
    })).toBe('Darlehen. Betrag EUR 1.00.');
  });

  it('gives only an end date as such', () => {
    expect(contractTextFromFields({ endDate: '20301231' })).toBe('Vertrag. Ende 31.12.2030.');
  });
});
