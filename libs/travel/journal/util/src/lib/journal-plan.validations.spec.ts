import { describe, expect, it } from 'vitest';
import type { PlannedStop } from '@okr/shared-models';
import { PLAN_MAX_STOPS, PLAN_NOTE_MAX } from './journal-plan.util';
import { planValidations } from './journal-plan.validations';

const stop = (patch: Partial<PlannedStop> = {}): PlannedStop =>
  ({ key: 's1', placeName: 'Ushuaia', latitude: -54.8, longitude: -68.3, startDate: '20270110', ...patch });

describe('planValidations (1.234)', () => {
  it('accepts a plan of valid stops, and an empty plan', () => {
    expect(planValidations({ stops: [stop(), stop({ key: 's2', endDate: '20270112', note: 'Hafen' })] }).isValid()).toBe(true);
    expect(planValidations({ stops: [] }).isValid()).toBe(true);
  });

  it('rejects a stop without a place', () => {
    const r = planValidations({ stops: [stop({ placeName: '' })] });
    expect(r.getErrors('stops[0].placeName').length).toBeGreaterThan(0);
  });

  it('accepts coordinates up to the poles and the date line, rejects them beyond', () => {
    expect(planValidations({ stops: [stop({ latitude: -90, longitude: 180 })] }).isValid()).toBe(true);
    expect(planValidations({ stops: [stop({ latitude: 90, longitude: -180 })] }).isValid()).toBe(true);
    const r = planValidations({ stops: [stop({ latitude: -90.5, longitude: 180.1 })] });
    expect(r.getErrors('stops[0].latitude').length).toBeGreaterThan(0);
    expect(r.getErrors('stops[0].longitude').length).toBeGreaterThan(0);
  });

  it('rejects an emptied or unreadable coordinate (a stop added without the search)', () => {
    const empty = { latitude: null, longitude: Number.NaN } as unknown as Partial<PlannedStop>;
    const r = planValidations({ stops: [stop(empty)] });
    expect(r.getErrors('stops[0].latitude').length).toBeGreaterThan(0);
    expect(r.getErrors('stops[0].longitude').length).toBeGreaterThan(0);
  });

  it('rejects a stop without a start date or with an invalid one', () => {
    expect(planValidations({ stops: [stop({ startDate: '' })] }).getErrors('stops[0].startDate').length).toBeGreaterThan(0);
    expect(planValidations({ stops: [stop({ startDate: '20271340' })] }).getErrors('stops[0].startDate').length).toBeGreaterThan(0);
  });

  it('rejects an end before the start, accepts the same day', () => {
    expect(planValidations({ stops: [stop({ endDate: '20270109' })] }).getErrors('stops[0].endDate').length).toBeGreaterThan(0);
    expect(planValidations({ stops: [stop({ endDate: '20270110' })] }).isValid()).toBe(true);
  });

  it('rejects a note that is too long', () => {
    const r = planValidations({ stops: [stop(), stop({ key: 's2', note: 'x'.repeat(PLAN_NOTE_MAX + 1) })] });
    expect(r.getErrors('stops[1].note').length).toBeGreaterThan(0);
  });

  it('rejects more than the maximum number of stops', () => {
    const stops = Array.from({ length: PLAN_MAX_STOPS + 1 }, (_, i) => stop({ key: `s${i}` }));
    expect(planValidations({ stops }).getErrors('stops').length).toBeGreaterThan(0);
  });
});
