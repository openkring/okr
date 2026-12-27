import { enforce, omitWhen, staticSuite, test } from 'vest';
import { LONG_NAME_LENGTH, SHORT_NAME_LENGTH, URL_LENGTH } from '@okr/shared-constants';
import { COST_SEGMENTS, COST_SOURCES, CONTRACT_STATES, CONTRACT_TYPES, ContractModel } from '@okr/shared-models';
import { baseValidations, dateValidations, numberValidations, stringValidations } from '@okr/shared-util-core';

export const contractValidations = staticSuite((model: ContractModel, tenants: string, tags: string) => {
  baseValidations(model, tenants, tags, LONG_NAME_LENGTH);
  stringValidations('name', model.name, LONG_NAME_LENGTH, 1, true);
  stringValidations('contractNumber', model.contractNumber, SHORT_NAME_LENGTH);
  test('contractType', '@business/contract/util.validation.type', () => { enforce(CONTRACT_TYPES.includes(model.contractType)).isTruthy(); });
  test('state', '@business/contract/util.validation.state', () => { enforce(CONTRACT_STATES.includes(model.state)).isTruthy(); });
  dateValidations('signingDate', model.signingDate);
  dateValidations('startDate', model.startDate);
  dateValidations('endDate', model.endDate);
  test('endDate', '@business/contract/util.validation.endBeforeStart', () => {
    if (model.startDate && model.endDate) enforce(model.endDate >= model.startDate).isTruthy();
  });
  numberValidations('autoRenewMonths', model.autoRenewMonths, true, 0, 120);
  test('autoRenewMonths', '@business/contract/util.validation.renewNeedsEnd', () => {
    if (model.autoRenewMonths > 0) enforce(model.endDate).isNotEmpty();
  });
  test('parties', '@business/contract/util.validation.parties', () => { enforce((model.parties ?? []).length).greaterThanOrEquals(1); });
  if (model.contractType === 'loan' || model.contractType === 'mortgage') {
    test('loan', '@business/contract/util.validation.loanRequired', () => { enforce(model.loan).isNotNullish(); });
    if (model.loan) {
      numberValidations('loan.interestRate', model.loan.interestRate, false, 0, 100);
      dateValidations('loan.rateFixedUntil', model.loan.rateFixedUntil);
      dateValidations('loan.maturityDate', model.loan.maturityDate);
      dateValidations('loan.outstandingAsOf', model.loan.outstandingAsOf);
    }
  }
  if (model.contractType === 'subscription' && model.subscription) {
    const sub = model.subscription;
    // plan is free text; segment / costSource are catalogue values; processorKey and sourceAccountId are a
    // selector and a provider-side id the user cannot shorten, so they carry no length cap (building-forms)
    stringValidations('subscription.plan', sub.plan, SHORT_NAME_LENGTH);
    test('subscription.segment', '@business/contract/util.validation.subscriptionSegment', () => { enforce(COST_SEGMENTS.includes(sub.segment)).isTruthy(); });
    test('subscription.costSource', '@business/contract/util.validation.subscriptionCostSource', () => { enforce(COST_SOURCES.includes(sub.costSource)).isTruthy(); });
    httpsUrlValidations('subscription.billingUrl', sub.billingUrl);
    httpsUrlValidations('subscription.dpaUrl', sub.dpaUrl);
  }
});

/** An optional link that must be https (it is opened from the cost dashboard). */
function httpsUrlValidations(fieldName: string, url: string): void {
  stringValidations(fieldName, url, URL_LENGTH);
  omitWhen(!url, () => {
    test(fieldName, '@business/contract/util.validation.subscriptionUrl', () => { enforce(url.startsWith('https://')).isTruthy(); });
  });
}

/** What "Kündigung erfassen" collects (spec 1.5 §8). */
export interface ContractNoticeData {
  noticeGivenDate: string;
  noticeGivenBy: 'us' | 'them' | '';
}

export const contractNoticeValidations = staticSuite((model: ContractNoticeData) => {
  dateValidations('noticeGivenDate', model.noticeGivenDate);
  test('noticeGivenDate', '@business/contract/util.validation.noticeDate', () => { enforce(model.noticeGivenDate).isNotEmpty(); });
  test('noticeGivenBy', '@business/contract/util.validation.noticeBy', () => { enforce(['us', 'them'].includes(model.noticeGivenBy)).isTruthy(); });
});
