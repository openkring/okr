import type { PlannedStop } from '@okr/shared-models';
import { enforce, omitWhen, staticSuite, test } from 'vest';
import { LONG_NAME_LENGTH } from '@okr/shared-constants';
import { dateValidations, stringValidations } from '@okr/shared-util-core';

import { isCoordinate, PLAN_LATITUDE_MAX, PLAN_LONGITUDE_MAX, PLAN_MAX_STOPS, PLAN_NOTE_MAX } from './journal-plan.util';

const PFX = '@travel/journal/feature.plan.';

/** «Reiseplan bearbeiten» (1.234): the stops in travel order. Errors are filed per stop as `stops[i].<field>`. */
export interface PlanFormModel { stops: PlannedStop[] }

export const planValidations = staticSuite((model: PlanFormModel) => {
  const stops = model.stops ?? [];
  test('stops', PFX + 'too_many', () => {
    enforce(stops.length).lessThanOrEquals(PLAN_MAX_STOPS);
  });
  // a plan over the limit cannot be saved anyway: its stops are not checked one by one (hundreds of rules per keystroke)
  if (stops.length > PLAN_MAX_STOPS) return;
  stops.forEach((s, i) => {
    const f = (name: string) => `stops[${i}].${name}`;
    stringValidations(f('placeName'), s.placeName, LONG_NAME_LENGTH, 1, true);
    // the position is set by the place search or typed in (places the search does not know, a wrong hit)
    test(f('latitude'), PFX + 'latitude_range', () => {
      enforce(isCoordinate(s.latitude, PLAN_LATITUDE_MAX)).isTruthy();
    });
    test(f('longitude'), PFX + 'longitude_range', () => {
      enforce(isCoordinate(s.longitude, PLAN_LONGITUDE_MAX)).isTruthy();
    });
    test(f('startDate'), PFX + 'date_required', () => {
      enforce(s.startDate).isNotEmpty();
    });
    dateValidations(f('startDate'), s.startDate);
    omitWhen(!s.endDate, () => {
      dateValidations(f('endDate'), s.endDate);
      test(f('endDate'), PFX + 'end_before_start', () => {
        enforce((s.endDate ?? '') >= s.startDate).isTruthy();
      });
    });
    omitWhen(s.note === undefined, () => {
      stringValidations(f('note'), s.note, PLAN_NOTE_MAX);
    });
  });
});
