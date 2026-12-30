import { omitWhen, staticSuite } from 'vest';

import { numberValidations } from '@okr/shared-util-core';

import { MIN_EXPORT_YEAR, TripExportFormData } from './trip-export.util';

/** The year is the only thing the user types; every other choice comes from a list. */
export const tripExportValidations = staticSuite((data: TripExportFormData, currentYear: number) => {
  omitWhen(data.period === 'comparison', () => {
    numberValidations('year', data.year, true, MIN_EXPORT_YEAR, currentYear);
  });
});
