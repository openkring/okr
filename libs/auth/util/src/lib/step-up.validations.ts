import { staticSuite } from 'vest';

import { PASSWORD_MAX_LENGTH } from '@okr/shared-constants';
import { stringValidations } from '@okr/shared-util-core';

/** What the step-up dialog collects. */
export interface StepUpCredentials {
  password: string;
}

/** No minimum length: the field takes an existing password, and only the server knows whether it is right. */
export const stepUpValidations = staticSuite((model: StepUpCredentials) => {
  stringValidations('password', model.password, PASSWORD_MAX_LENGTH, 0, true);
});
