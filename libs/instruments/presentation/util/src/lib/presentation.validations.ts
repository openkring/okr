import { staticSuite } from 'vest';

import { DESCRIPTION_LENGTH, SHORT_NAME_LENGTH } from '@okr/shared-constants';
import { PresentationModel } from '@okr/shared-models';
import { baseValidations, booleanValidations, numberValidations, stringValidations } from '@okr/shared-util-core';

/** Shortest and longest auto-advance time a presentation may set as its default (ms). */
export const MIN_DEFAULT_DWELL_MS = 1000;
export const MAX_DEFAULT_DWELL_MS = 60000;

/**
 * The presentation settings as the settings modal edits them. Items and stops are edited by the
 * canvas and their own modals (see the item and stop suites). The background comes from a colour
 * picker ('' = theme default), so it is checked for type only, never capped.
 */
export const presentationValidations = staticSuite((model: PresentationModel, tenants: string, tags: string) => {
  baseValidations(model, tenants, tags, SHORT_NAME_LENGTH);
  stringValidations('name', model.name, SHORT_NAME_LENGTH, 1, true);
  stringValidations('description', model.description, DESCRIPTION_LENGTH);
  booleanValidations('isPublished', model.isPublished);
  booleanValidations('autoAdvance', model.autoAdvance);
  booleanValidations('loop', model.loop);
  numberValidations('defaultDwellMs', model.defaultDwellMs, true, MIN_DEFAULT_DWELL_MS, MAX_DEFAULT_DWELL_MS);
  stringValidations('background', model.background);
});
