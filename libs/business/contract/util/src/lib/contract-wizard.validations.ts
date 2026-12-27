import { enforce, staticSuite, test } from 'vest';
import { LONG_NAME_LENGTH, SHORT_NAME_LENGTH } from '@okr/shared-constants';
import { CONTRACT_TYPES } from '@okr/shared-models';
import { dateValidations, stringValidations } from '@okr/shared-util-core';
import type { ContractStandardFields } from './contract-generated.util';
import { CONFIDENTIALITY_LEVELS } from './contract-options';

/** The standard fields of a generated contract, with the limits of `invalidStandardFields`, which the server checks. */
export const contractWizardValidations = staticSuite((model: ContractStandardFields) => {
  stringValidations('name', model.name, LONG_NAME_LENGTH, 1, true);
  stringValidations('contractNumber', model.contractNumber, SHORT_NAME_LENGTH);
  test('contractType', '@business/contract/util.validation.type', () => { enforce(CONTRACT_TYPES.includes(model.contractType)).isTruthy(); });
  test('confidentiality', '@business/contract/util.validation.confidentiality', () => { enforce(CONFIDENTIALITY_LEVELS.includes(model.confidentiality)).isTruthy(); });
  dateValidations('startDate', model.startDate);
  dateValidations('endDate', model.endDate);
  test('endDate', '@business/contract/util.validation.endBeforeStart', () => {
    if (model.startDate && model.endDate) enforce(model.endDate >= model.startDate).isTruthy();
  });
});
