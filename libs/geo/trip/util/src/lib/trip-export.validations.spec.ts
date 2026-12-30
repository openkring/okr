import { describe, expect, it } from 'vitest';

import { newTripExportFormData } from './trip-export.util';
import { tripExportValidations } from './trip-export.validations';

const base = newTripExportFormData(2026);

describe('tripExportValidations', () => {
  it.each([2000, 2026])('accepts %s', (year) => {
    expect(tripExportValidations({ ...base, year }, 2026).isValid()).toBe(true);
  });
  it.each([1999, 2027, 2025.5, null])('rejects %s', (year) => {
    expect(tripExportValidations({ ...base, year: year as number }, 2026).getErrors('year').length).toBeGreaterThan(0);
  });
  it('ignores the year in the comparison', () => {
    expect(tripExportValidations({ ...base, period: 'comparison', year: 1 }, 2026).isValid()).toBe(true);
  });
});
