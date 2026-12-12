import { enforce, staticSuite, test } from 'vest';

import { BEFORE_AFTER_ORIENTATIONS, BeforeAfterSection } from '@okr/shared-models';
import { stringValidations } from '@okr/shared-util-core';
import { SHORT_NAME_LENGTH } from '@okr/shared-constants';

import { baseSectionValidations } from './base-section.validations';

/** The captions on the two pictures; the configuration's `[maxLength]` binds to this very constant. */
export const BEFORE_AFTER_LABEL_LENGTH = SHORT_NAME_LENGTH;

export const beforeAfterSectionValidations = staticSuite((model: BeforeAfterSection) => {
  baseSectionValidations(model);
  const config = model.properties;

  test('beforeAfter.before', 'required', () => {
    enforce(config?.before?.url?.trim() ?? '').isNotEmpty();
  });
  test('beforeAfter.after', 'required', () => {
    enforce(config?.after?.url?.trim() ?? '').isNotEmpty();
  });

  test('beforeAfter.orientation', 'invalidEnum', () => {
    enforce((BEFORE_AFTER_ORIENTATIONS as readonly string[]).includes(config?.orientation)).isTruthy();
  });

  test('beforeAfter.start', 'invalidValue', () => {
    const start = config?.start;
    enforce(typeof start === 'number' && start >= 0 && start <= 100).isTruthy();
  });

  stringValidations('beforeAfter.beforeLabel', config?.beforeLabel, BEFORE_AFTER_LABEL_LENGTH);
  stringValidations('beforeAfter.afterLabel', config?.afterLabel, BEFORE_AFTER_LABEL_LENGTH);
});
