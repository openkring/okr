import { describe, expect, it } from 'vitest';
import { ContractModel } from '@okr/shared-models';
import { contractValidations, contractNoticeValidations } from './contract.validations';
import { newSubscriptionTerms } from './contract.util';

describe('contractNoticeValidations', () => {
  it('accepts a date and who gave notice', () => {
    expect(contractNoticeValidations({ noticeGivenDate: '20261002', noticeGivenBy: 'us' }).isValid()).toBe(true);
  });
  it('requires the date', () => {
    const r = contractNoticeValidations({ noticeGivenDate: '', noticeGivenBy: 'them' });
    expect(r.isValid()).toBe(false);
    expect(r.getErrors('noticeGivenDate').length).toBeGreaterThan(0);
  });
  it('requires us or them', () => {
    const r = contractNoticeValidations({ noticeGivenDate: '20261002', noticeGivenBy: '' });
    expect(r.getErrors('noticeGivenBy').length).toBeGreaterThan(0);
  });
});

describe('contractValidations subscription terms', () => {
  const sub = (patch: Record<string, unknown>, contractType = 'subscription') =>
    ({ ...new ContractModel('t1'), contractType, subscription: { ...newSubscriptionTerms(), ...patch } }) as unknown as ContractModel;
  const run = (m: ContractModel) => contractValidations(m, 't1', '');

  it('billingUrl and dpaUrl must be https URLs when set', () => {
    expect(run(sub({ billingUrl: 'http://x.com' })).getErrors('subscription.billingUrl').length).toBeGreaterThan(0);
    expect(run(sub({ dpaUrl: 'not a url' })).getErrors('subscription.dpaUrl').length).toBeGreaterThan(0);
    expect(run(sub({ billingUrl: 'https://console.firebase.google.com/billing', dpaUrl: 'https://x.com/dpa' })).getErrors('subscription.billingUrl')).toEqual([]);
    expect(run(sub({})).getErrors('subscription.billingUrl')).toEqual([]);
  });
  it('segment and costSource must be catalogue values', () => {
    expect(run(sub({ segment: 'bogus' })).getErrors('subscription.segment').length).toBeGreaterThan(0);
    expect(run(sub({ costSource: 'bogus' })).getErrors('subscription.costSource').length).toBeGreaterThan(0);
    expect(run(sub({ segment: 'marketing', costSource: 'api' })).getErrors('subscription.segment')).toEqual([]);
    expect(run(sub({ segment: 'membership' })).getErrors('subscription.segment')).toEqual([]);
  });
  it('accepts a long imported document id (the save bar must appear)', () => {
    const m = { ...sub({ segment: 'development' }), okey: 'sub_bkg_parallels-desktop-for-mac-pro-1-year', name: 'Parallels Desktop for Mac',
      state: 'noticeGiven', startDate: '20220215', endDate: '20270215', effectiveEndDate: '20270215', noticeGivenDate: '20260522', noticeGivenBy: 'us',
      parties: [{ role: 'counterparty', avatar: { key: 'k', name1: '', name2: 'Parallels', label: '', modelType: 'org', type: '', subType: '' } }] } as unknown as ContractModel;
    const r = run(m);
    expect(r.getErrors()).toEqual({});
    expect(r.isValid()).toBe(true);
  });
  it('has no length cap on processorKey or sourceAccountId', () => {
    const long = 'x'.repeat(500);
    const r = run(sub({ processorKey: long, sourceAccountId: long }));
    expect(r.getErrors('subscription.processorKey')).toEqual([]);
    expect(r.getErrors('subscription.sourceAccountId')).toEqual([]);
  });
  it('subscription fields are not validated on other types', () => {
    const r = run(sub({ billingUrl: 'http://x.com', segment: 'bogus' }, 'lease'));
    expect(r.getErrors('subscription.billingUrl')).toEqual([]);
    expect(r.getErrors('subscription.segment')).toEqual([]);
  });
});
