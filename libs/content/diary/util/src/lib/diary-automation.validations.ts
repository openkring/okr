import { enforce, omitWhen, staticSuite, test } from 'vest';

import { DiaryAutomation } from '@okr/shared-models';
import { checkTime } from '@okr/shared-util-core';

const PFX = '@content/diary/feature.validation.';

function clockTime(fieldName: string, value: string | undefined): void {
  test(fieldName, PFX + 'timeInvalid', () => {
    enforce(/^\d{2}:\d{2}$/.test(value ?? '') && checkTime(value ?? '')).isTruthy();
  });
}

/** Only the times of a switched-on part are checked; a hidden field must never block saving. */
export const diaryAutomationValidations = staticSuite((model: DiaryAutomation) => {
  // always runs: Vest reports a suite in which no test ran as not valid
  test('createEntry', PFX + 'timeInvalid', () => {
    enforce(typeof model?.createEntry).equals('boolean');
  });
  omitWhen(!model?.createEntry, () => clockTime('entryTime', model?.entryTime));
  omitWhen(!model?.addLocation, () => {
    clockTime('morningTime', model?.morningTime);
    clockTime('eveningTime', model?.eveningTime);
    test('eveningTime', PFX + 'eveningTooEarly', () => {
      enforce((model?.eveningTime ?? '') > (model?.morningTime ?? '')).isTruthy();
    });
  });
});
