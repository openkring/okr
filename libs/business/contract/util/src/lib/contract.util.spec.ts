import { describe, expect, it } from 'vitest';
import { AVATAR_INFO_SHAPE, ContractModel } from '@okr/shared-models';
import {
  applyContractTypeChange, contractChanges, applyDerivedFields, coalesceContract, withoutForeignTerms, newSubscriptionTerms, clearedContractFields, derivePartyPersonKeys, formatLeadDays, getContractIndex, isLoanType, newContractModel, newLoanTerms,
  parseLeadDays, sumLoans, toContractCreatePayload, yearlyOrOncePrice, sortContracts,
} from './contract.util';

const av = (key: string, modelType: 'person' | 'org', name2 = 'X') => ({ ...AVATAR_INFO_SHAPE, key, modelType, name1: 'A', name2 });

describe('derivePartyPersonKeys', () => {
  it('persons only, unique, no empty keys', () => {
    expect(derivePartyPersonKeys([
      { role: 'counterparty', avatar: av('p1', 'person') },
      { role: 'guarantor', avatar: av('p1', 'person') },
      { role: 'internal', avatar: av('o1', 'org') },
      { role: 'counterparty', avatar: av('', 'person') },
    ])).toEqual(['p1']);
  });
});

describe('contractChanges', () => {
  const opened = Object.assign(new ContractModel('t1'), {
    okey: 'c1', name: 'Mandat', contractType: 'mandate', state: 'negotiating', notes: 'alt', startDate: '20270101', endDate: '20301231',
    parties: [{ role: 'counterparty', avatar: av('p1', 'person') }], documents: [{ docKey: 'd1' }],
  }) as ContractModel;
  const activated = { ...opened, okey: '', state: 'active', signingDate: '20270105', documents: [{ docKey: 'd1_signed' }], nextDeadline: '20301231', nextDeadlineKind: 'end' } as ContractModel;

  it('has only what the user changed, so that an activation meanwhile stays', () => {
    const { fields, cleared } = contractChanges(opened, { ...opened, notes: 'neu' }, activated, '20270110');
    for (const key of ['state', 'signingDate', 'documents', 'remindersSent', 'name', 'okey']) expect(fields, key).not.toHaveProperty(key);
    expect(fields.notes).toBe('neu');
    expect(cleared).toEqual([]);
  });
  it('fits the deadline to the contract that is stored now', () => {
    const expected = applyDerivedFields({ ...activated, endDate: '20291231' }, '20270110');
    expect(contractChanges(opened, { ...opened, endDate: '20291231' }, activated, '20270110').fields).toMatchObject({
      endDate: '20291231', nextDeadline: expected.nextDeadline, nextDeadlineKind: expected.nextDeadlineKind,
    });
    expect(expected.nextDeadline).toBe('20291231');
  });
  it('takes parties that somebody else has added since', () => {
    const stored = { ...activated, parties: [...opened.parties, { role: 'guarantor', avatar: av('p2', 'person') }] } as ContractModel;
    const { fields } = contractChanges(opened, { ...opened, name: 'Neu' }, stored, '20270110');
    expect(fields).toMatchObject({ name: 'Neu', partyPersonKeys: ['p1', 'p2'] });
    expect(fields).not.toHaveProperty('parties');
    expect(fields.index).toContain('n:Neu');
  });
  it('writes a notice and an archiving over any state', () => {
    expect(contractChanges(opened, { ...opened, state: 'noticeGiven', noticeGivenDate: '20270109' } as ContractModel, activated, '20270110').fields)
      .toMatchObject({ state: 'noticeGiven', noticeGivenDate: '20270109' });
    const { fields } = contractChanges(opened, { ...opened, isArchived: true }, activated, '20270110');
    expect(fields.isArchived).toBe(true);
    expect(fields).not.toHaveProperty('state');
  });
  it('names a cleared field only when the user cleared it', () => {
    const withValue = { ...opened, value: newLoanTerms().principal, responsible: undefined } as ContractModel;
    const stored = { ...activated, value: withValue.value, responsible: av('p3', 'person') } as ContractModel;
    const { fields, cleared } = contractChanges(withValue, { ...withValue, value: undefined }, stored, '20270110');
    expect(cleared).toEqual(['value']);
    expect(fields).not.toHaveProperty('value');
  });
  it('does not take the defaults of an old contract for a change', () => {
    const old = { ...opened, billKeys: undefined, responsible: null } as unknown as ContractModel;
    const { fields } = contractChanges(old, structuredClone({ ...coalesceContract(old), responsible: undefined }), old, '20270110');
    expect(Object.keys(fields).sort()).toEqual(['index', 'isStrictlyConfidential', 'nextDeadline', 'nextDeadlineKind', 'partyPersonKeys']);
  });
});

describe('applyDerivedFields', () => {
  it('sets keys, strict flag, next deadline and index without mutating', () => {
    const c = Object.assign(new ContractModel('t1'), {
      name: 'Darlehen Muster', contractType: 'loan', state: 'active', endDate: '20301231',
      confidentiality: 'strictlyConfidential', parties: [{ role: 'counterparty', avatar: av('p9', 'person', 'Muster') }],
    }) as ContractModel;
    const d = applyDerivedFields(c, '20270101');
    expect(d.partyPersonKeys).toEqual(['p9']);
    expect(d.isStrictlyConfidential).toBe(true);
    expect(d.nextDeadline).toBe('20301231');
    expect(d.nextDeadlineKind).toBe('end');
    expect(d.index).toContain('Darlehen Muster');
    expect(c.partyPersonKeys).toEqual([]);
  });
});

describe('newContractModel', () => {
  it('loan-ready defaults', () => {
    const c = newContractModel('scs');
    expect(c.tenants).toEqual(['scs']);
    expect(c.state).toBe('draft');
    expect(c.confidentiality).toBe('internal');
  });
});

describe('loan helpers', () => {
  it('isLoanType only for loan and mortgage', () => {
    expect(isLoanType('loan')).toBe(true);
    expect(isLoanType('mortgage')).toBe(true);
    expect(isLoanType('lease')).toBe(false);
    expect(isLoanType(undefined)).toBe(false);
  });
  it('newLoanTerms has a plain zero CHF principal', () => {
    const l = newLoanTerms();
    expect(l.principal).toEqual({ amount: 0, currency: 'CHF', periodicity: 'once' });
    expect(Object.getPrototypeOf(l.principal)).toBe(Object.prototype);
    expect(l.repayment).toBe('bullet');
  });
});

describe('lead days', () => {
  it('parses, dedupes and sorts descending', () => {
    expect(parseLeadDays('7, 90;30 30 x -1 0 2.5')).toEqual([90, 30, 7]);
    expect(parseLeadDays('')).toEqual([]);
  });
  it('parses partial input in any order without needing the formatted text', () => {
    expect(parseLeadDays('7, 90')).toEqual([90, 7]);
    expect(parseLeadDays('7, 9')).toEqual([9, 7]);
    expect(parseLeadDays('3, 30')).toEqual([30, 3]);
    expect(parseLeadDays('3, ')).toEqual([3]);
  });
  it('formats', () => {
    expect(formatLeadDays([90, 30])).toBe('90, 30');
    expect(formatLeadDays(undefined)).toBe('');
  });
});

describe('sumLoans', () => {
  const loan = (principal: number, outstanding: number, currency: 'CHF' | 'EUR' = 'CHF') => Object.assign(new ContractModel('t1'), {
    contractType: 'loan',
    loan: { ...newLoanTerms(), principal: { amount: principal, currency, periodicity: 'once' }, outstanding: { amount: outstanding, currency, periodicity: 'once' } },
  }) as ContractModel;

  it('sums CHF loans only and ignores contracts without loan terms', () => {
    expect(sumLoans([loan(100000, 80000), loan(50000, 0), loan(70000, 70000, 'EUR'), new ContractModel('t1')]))
      .toEqual({ principal: 150000, outstanding: 80000 });
  });

  it('is zero for an empty list', () => {
    expect(sumLoans([])).toEqual({ principal: 0, outstanding: 0 });
  });
});

describe('client write payloads', () => {
  const ref = { docKey: 'd1', role: 'contract' as const, title: 'V', docState: 'signed' as const };
  it('create starts with no files and no reminders, whatever the modal held', () => {
    const c = Object.assign(new ContractModel('t1'), { documents: [ref], remindersSent: ['x'] });
    const p = toContractCreatePayload(c);
    expect(p.documents).toEqual([]);
    expect(p.remindersSent).toEqual([]);
  });
  it('lists the unset clearable fields for deletion', () => {
    const c = new ContractModel('t1');
    expect(clearedContractFields(c)).toEqual(['responsible', 'notice', 'value', 'loan', 'subscription']);
    c.responsible = { ...AVATAR_INFO_SHAPE, key: 'p1', modelType: 'person' };
    c.loan = newLoanTerms();
    expect(clearedContractFields(c)).toEqual(['notice', 'value', 'subscription']);
  });
});

describe('getContractIndex', () => {
  it('tolerates a null party or one without an avatar (legacy / anonymized docs)', () => {
    const c = Object.assign(new ContractModel('t1'), {
      name: 'N', contractType: 'loan', contractNumber: '1',
      parties: [null, { role: 'guarantor' }, { role: 'counterparty', avatar: av('p1', 'person', 'Muster') }],
    }) as unknown as ContractModel;
    expect(getContractIndex(c)).toBe('n:N t:loan nr:1 p:A Muster');
  });
});

describe('applyContractTypeChange', () => {
  it('switching away from loan drops the loan terms', () => {
    const c = Object.assign(new ContractModel('t1'), { okey: 'c1', contractType: 'loan', loan: newLoanTerms() }) as ContractModel;
    const n = applyContractTypeChange(c, 'lease');
    expect(n.contractType).toBe('lease');
    expect(n.loan).toBeUndefined();
    expect(clearedContractFields(n)).toContain('loan');
  });
  it('a NEW contract switched to loan seeds terms and defaults internal → confidential', () => {
    const n = applyContractTypeChange(new ContractModel('t1'), 'loan');
    expect(n.loan).toEqual(newLoanTerms());
    expect(n.confidentiality).toBe('confidential');
  });
  it('keeps a deliberately chosen level and an existing contract\'s level', () => {
    const strict = Object.assign(new ContractModel('t1'), { confidentiality: 'strictlyConfidential' }) as ContractModel;
    expect(applyContractTypeChange(strict, 'mortgage').confidentiality).toBe('strictlyConfidential');
    const existing = Object.assign(new ContractModel('t1'), { okey: 'c1' }) as ContractModel;
    expect(applyContractTypeChange(existing, 'loan').confidentiality).toBe('internal');
  });
  it('keeps existing loan terms when switching between loan types', () => {
    const loan = { ...newLoanTerms(), interestRate: 2 };
    const c = Object.assign(new ContractModel('t1'), { contractType: 'loan', loan }) as ContractModel;
    expect(applyContractTypeChange(c, 'mortgage').loan).toBe(loan);
  });
});

describe('withoutForeignTerms', () => {
  const loan = newLoanTerms();
  const subscription = newSubscriptionTerms();
  const contract = (contractType: string) => ({ ...new ContractModel('t1'), contractType, loan, subscription }) as ContractModel;
  it('keeps only the terms of the type', () => {
    expect(withoutForeignTerms(contract('lease'))).toMatchObject({ loan: undefined, subscription: undefined });
    expect(withoutForeignTerms(contract('mortgage'))).toMatchObject({ loan, subscription: undefined });
    expect(withoutForeignTerms(contract('subscription'))).toMatchObject({ loan: undefined, subscription });
  });
  it('makes no terms where there are none', () => {
    const none = { ...contract('loan'), loan: undefined };
    expect(withoutForeignTerms(none).loan).toBeUndefined();
  });
});

describe('subscription terms', () => {
  it('newSubscriptionTerms has the documented defaults', () => {
    expect(newSubscriptionTerms()).toEqual({
      vendor: undefined, plan: '', segment: 'operational', costSource: 'manual', sourceAccountId: '',
      billingUrl: '', processorKey: '', dpaUrl: '', paymentAccountKey: '',
    });
  });
  it('legacy contract without billKeys reads as []', () => {
    const legacy = { ...new ContractModel('t1'), billKeys: undefined } as unknown as ContractModel;
    expect(coalesceContract(legacy).billKeys).toEqual([]);
  });
  it('subscription without terms gets defaults', () => {
    const c = { ...new ContractModel('t1'), contractType: 'subscription' } as ContractModel;
    expect(coalesceContract(c).subscription).toEqual(newSubscriptionTerms());
  });
  it('partial terms keep their values and gain the missing ones', () => {
    const c = { ...new ContractModel('t1'), contractType: 'subscription', subscription: { plan: 'Blaze', segment: 'marketing' } } as unknown as ContractModel;
    const s = coalesceContract(c).subscription;
    expect(s?.plan).toBe('Blaze');
    expect(s?.segment).toBe('marketing');
    expect(s?.costSource).toBe('manual');
    expect(s?.billingUrl).toBe('');
  });
  it('non-subscription contract keeps subscription undefined', () => {
    const c = { ...new ContractModel('t1'), contractType: 'lease' } as ContractModel;
    expect(coalesceContract(c).subscription).toBeUndefined();
  });
  it('switching to subscription seeds terms; away drops them', () => {
    const sub = applyContractTypeChange(new ContractModel('t1'), 'subscription');
    expect(sub.subscription).toEqual(newSubscriptionTerms());
    const back = applyContractTypeChange(sub, 'lease');
    expect(back.subscription).toBeUndefined();
    expect(clearedContractFields(back)).toContain('subscription');
  });
});

describe('yearlyOrOncePrice', () => {
  const withValue = (billingCycle: string, amount: number, periodicity = 'once', currency = 'USD'): ContractModel =>
    ({ ...new ContractModel('bkg'), billingCycle, value: { amount, currency, periodicity } });

  it('is undefined without a price', () => {
    expect(yearlyOrOncePrice(new ContractModel('bkg'))).toBeUndefined();
  });

  it('multiplies a monthly or quarterly price to a year', () => {
    expect(yearlyOrOncePrice(withValue('monthly', 10808))).toEqual({ amount: 129696, currency: 'USD', once: false });
    expect(yearlyOrOncePrice(withValue('quarterly', 2500))).toEqual({ amount: 10000, currency: 'USD', once: false });
  });

  it('keeps a yearly price', () => {
    expect(yearlyOrOncePrice(withValue('yearly', 56000, 'once', 'CHF'))).toEqual({ amount: 56000, currency: 'CHF', once: false });
  });

  it('falls back to the price periodicity when the contract has no billing cycle', () => {
    expect(yearlyOrOncePrice(withValue('', 1000, 'monthly'))).toEqual({ amount: 12000, currency: 'USD', once: false });
  });

  it('treats once, legacy free text and an unknown cycle as one-off', () => {
    expect(yearlyOrOncePrice(withValue('once', 50000))?.once).toBe(true);
    expect(yearlyOrOncePrice(withValue('', 50000))).toEqual({ amount: 50000, currency: 'USD', once: true });
    expect(yearlyOrOncePrice(withValue('alle 2 Jahre', 50000))?.once).toBe(true);
  });
});

describe('sortContracts', () => {
  const c = (name: string, extra: Partial<ContractModel> = {}): ContractModel => ({ ...new ContractModel('bkg'), name, ...extra });
  const names = (list: ContractModel[]) => list.map((x) => x.name);
  const list = [
    c('beta', { contractType: 'subscription', state: 'ended', nextDeadline: '', value: { amount: 1000, currency: 'CHF', periodicity: 'monthly' } }),
    c('Alpha', { contractType: 'lease', state: 'active', nextDeadline: '20270101' }),
    c('gamma', { contractType: 'loan', state: 'draft', nextDeadline: '20261231', value: { amount: 5000, currency: 'CHF', periodicity: 'once' } }),
  ];

  it('sorts by name, case-insensitive, both directions', () => {
    expect(names(sortContracts(list, 'name', true))).toEqual(['Alpha', 'beta', 'gamma']);
    expect(names(sortContracts(list, 'name', false))).toEqual(['gamma', 'beta', 'Alpha']);
  });

  it('sorts state by lifecycle, not alphabet', () => {
    expect(names(sortContracts(list, 'state', true))).toEqual(['gamma', 'Alpha', 'beta']);
  });

  it('sorts type by the label it is given', () => {
    const label = (x: ContractModel) => ({ subscription: 'Abo', lease: 'Miete', loan: 'Darlehen' } as Record<string, string>)[x.contractType];
    expect(names(sortContracts(list, 'type', true, label))).toEqual(['beta', 'gamma', 'Alpha']);
  });

  it('keeps a missing deadline or price last in either direction', () => {
    expect(names(sortContracts(list, 'deadline', true))).toEqual(['gamma', 'Alpha', 'beta']);
    expect(names(sortContracts(list, 'deadline', false))).toEqual(['Alpha', 'gamma', 'beta']);
    // beta 12'000/yr, gamma 5'000 one-off, Alpha no price
    expect(names(sortContracts(list, 'price', true))).toEqual(['gamma', 'beta', 'Alpha']);
    expect(names(sortContracts(list, 'price', false))).toEqual(['beta', 'gamma', 'Alpha']);
  });

  it('does not mutate the input', () => {
    const copy = [...list];
    sortContracts(list, 'name', false);
    expect(list).toEqual(copy);
  });
});
