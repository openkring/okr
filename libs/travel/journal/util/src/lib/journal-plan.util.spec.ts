import { describe, expect, it } from 'vitest';
import { planOf, PLAN_MAX_STOPS, PLAN_NOTE_MAX } from './journal-plan.util';

const stop = (key: string, extra: Record<string, unknown> = {}) => ({ key, placeName: `P ${key}`, latitude: -64.8, longitude: -62.5, startDate: '20270110', ...extra });

describe('planOf', () => {
  it('reads an absent or malformed plan as no plan', () => {
    expect(planOf(undefined)).toEqual([]);
    expect(planOf('x')).toEqual([]);
    expect(planOf({})).toEqual([]);
  });

  it('keeps well-formed stops in order', () => {
    expect(planOf([stop('a'), stop('b', { endDate: '20270112', transport: 'ship', note: 'Landgang' })])).toEqual([
      stop('a'), stop('b', { endDate: '20270112', transport: 'ship', note: 'Landgang' }),
    ]);
  });

  it('drops stops without a key or finite coordinates, and a duplicate key after the first', () => {
    const plan = planOf([stop('a'), { ...stop('b'), key: 3 }, stop('c', { latitude: Number.NaN }), stop('d', { longitude: '1' }), stop('a', { placeName: 'dup' }), null]);
    expect(plan.map((s) => s.key)).toEqual(['a']);
    expect(plan[0]?.placeName).toBe('P a');
  });

  it('drops an unknown transport and non-string optional fields', () => {
    const [s] = planOf([stop('a', { transport: 'rocket', endDate: 5, note: 7 })]);
    expect(s).toEqual(stop('a'));
  });

  it('caps the note and the number of stops', () => {
    const [s] = planOf([stop('a', { note: 'x'.repeat(PLAN_NOTE_MAX + 10) })]);
    expect(s?.note?.length).toBe(PLAN_NOTE_MAX);
    expect(planOf(Array.from({ length: PLAN_MAX_STOPS + 5 }, (_, i) => stop(`s${i}`)))).toHaveLength(PLAN_MAX_STOPS);
  });
});
