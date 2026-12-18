import { enforce, staticSuite, test } from 'vest';
import { stringValidations } from '@okr/shared-util-core';

import { SECURITY_EVENT_PAGE_I18N_KEYS } from './security-event-i18n';
import { SECURITY_LOCK_REASON_LENGTH } from './security-lock.util';

/** Form model of the lock modal: why the operator locks or unlocks the project. Required, trimmed on save. */
export interface SecurityLockFormModel {
  lockReason: string;
}

export function newSecurityLockFormModel(): SecurityLockFormModel {
  return { lockReason: '' };
}

/** Mirrors the checks of `setSecurityLock`: required after trimming, at most SECURITY_LOCK_REASON_LENGTH. */
export const securityLockValidations = staticSuite((model: SecurityLockFormModel) => {
  stringValidations('lockReason', model.lockReason, SECURITY_LOCK_REASON_LENGTH);
  test('lockReason', SECURITY_EVENT_PAGE_I18N_KEYS.validation_reason_required, () => {
    enforce(model.lockReason).isNotBlank();
  });
});
