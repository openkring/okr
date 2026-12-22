import { staticSuite } from 'vest';

import { DESCRIPTION_LENGTH } from '@okr/shared-constants';
import { PresentationEasing, PresentationStop, PresentationTransition } from '@okr/shared-models';
import { booleanValidations, numberValidations, stringValidations, stringsValidations } from '@okr/shared-util-core';

export const PRESENTATION_TRANSITIONS: PresentationTransition[] = ['fly', 'cut', 'fade', 'pan'];
export const PRESENTATION_EASINGS: PresentationEasing[] = ['linear', 'ease-in-out'];
export const MAX_STOP_DURATION_MS = 5000;
export const MAX_STOP_DWELL_MS = 60000;

/**
 * One stop as the stop modal edits it: the leg that leads into it (transition, duration, easing,
 * via overview), how long it stays in automatic mode (0 = the presentation's default) and the
 * presenter notes. What the stop frames is set on the canvas, so it carries no rules here.
 */
export const presentationStopValidations = staticSuite((stop: PresentationStop) => {
  stringsValidations('transition', stop.transition, PRESENTATION_TRANSITIONS);
  stringsValidations('easing', stop.easing, PRESENTATION_EASINGS);
  numberValidations('durationMs', stop.durationMs, true, 0, MAX_STOP_DURATION_MS);
  numberValidations('dwellMs', stop.dwellMs, true, 0, MAX_STOP_DWELL_MS);
  booleanValidations('viaOverview', stop.viaOverview);
  stringValidations('notes', stop.notes, DESCRIPTION_LENGTH);
});
