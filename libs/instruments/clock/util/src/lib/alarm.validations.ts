import { enforce, staticSuite, test } from 'vest';
import { stringValidations } from '@okr/shared-util-core';

import { ALARM_LABEL_LENGTH, ALARM_WEEKDAYS } from './clock.model';
import { AlarmFormModel, isAlarmTime } from './alarm.util';
import { PFX } from './scope';

// Vest messages are i18n keys: okr-error-note resolves any message starting with '@'.
export const alarmValidations = staticSuite((model: AlarmFormModel) => {
  test('time', PFX + 'alarm.validation.time', () => {
    enforce(isAlarmTime(model.time)).isTruthy();
  });
  stringValidations('label', model.label, ALARM_LABEL_LENGTH);
  test('days', PFX + 'alarm.validation.days', () => {
    enforce(model.days.every((d) => (ALARM_WEEKDAYS as readonly number[]).includes(Number(d)))).isTruthy();
  });
});
