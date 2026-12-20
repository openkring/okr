import { describe, expect, it } from 'vitest';
import { nextPlannedStop, plannedStopChoices, planOf, planStopDetail, planRouteParts, plannedStopStates, PLAN_MAX_STOPS, PLAN_NOTE_MAX, tappedPosition } from './journal-plan.util';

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

describe('plannedStopStates', () => {
  const plan = ['s1', 's2', 's3', 's4', 's5'].map((k, i) => ({ ...stop(k), latitude: i, longitude: i * 10 }));
  const states = (keys: (string | undefined)[]) => [...plannedStopStates(plan, keys.map((plannedStopKey) => ({ plannedStopKey }))).values()];

  it('marks every stop ahead before any footprint', () => {
    expect(states([])).toEqual(['ahead', 'ahead', 'ahead', 'ahead', 'ahead']);
  });

  it('skips the stops before the furthest visited one, by plan order', () => {
    expect(states(['s3'])).toEqual(['skipped', 'skipped', 'visited', 'ahead', 'ahead']);
  });

  it('counts a late footprint for an early stop as visited', () => {
    expect(states(['s3', 's1'])).toEqual(['visited', 'skipped', 'visited', 'ahead', 'ahead']);
  });

  it('ignores unplanned and dangling links', () => {
    expect(states([undefined, '', 'gone'])).toEqual(['ahead', 'ahead', 'ahead', 'ahead', 'ahead']);
  });

  it('nextPlannedStop is the first stop ahead', () => {
    expect(nextPlannedStop(plan, plannedStopStates(plan, [{ plannedStopKey: 's3' }]))?.key).toBe('s4');
    expect(nextPlannedStop(plan, plannedStopStates(plan, [{ plannedStopKey: 's5' }]))).toBeUndefined();
  });

  it('planRouteParts: the whole plan behind, the rest ahead from the latest real position', () => {
    const parts = planRouteParts(plan, plannedStopStates(plan, [{ plannedStopKey: 's3' }]), [9, 99]);
    expect(parts.behind).toEqual([[0, 0], [1, 10], [2, 20], [3, 30], [4, 40]]);
    expect(parts.ahead).toEqual([[9, 99], [3, 30], [4, 40]]);
  });

  it('planRouteParts: with nothing visited, the whole plan is ahead', () => {
    const parts = planRouteParts(plan, plannedStopStates(plan, []));
    expect(parts.ahead).toEqual(parts.behind);
  });
});

describe('plannedStopChoices', () => {
  it('labels each stop with its place and day, in plan order', () => {
    const plan = [{ ...stop('s1'), placeName: 'Ushuaia', startDate: '20270110' }, { ...stop('s2'), placeName: 'Neko Harbour', startDate: '' }];
    expect(plannedStopChoices(plan)).toEqual([{ key: 's1', label: 'Ushuaia · 10.01.' }, { key: 's2', label: 'Neko Harbour' }]);
  });
});

describe('planStopDetail', () => {
  const labels = { ship: 'Schiff' };
  it('joins dates, transport and note', () => {
    expect(planStopDetail({ ...stop('s1'), startDate: '20270110', endDate: '20270112', transport: 'ship', note: 'Hafen' }, labels))
      .toBe('10.01.–12.01. · Schiff · Hafen');
  });
  it('shows a single day once and leaves out what is missing', () => {
    expect(planStopDetail({ ...stop('s1'), startDate: '20270110', endDate: '20270110' }, labels)).toBe('10.01.');
    expect(planStopDetail({ ...stop('s1'), startDate: '' }, labels)).toBe('');
  });
});

describe('tappedPosition', () => {
  it('rounds a tap to about a metre', () => {
    expect(tappedPosition(-64.8412345678, -62.5312345678)).toEqual({ lat: -64.84123, lng: -62.53123 });
  });

  it('wraps a longitude panned across the date line into -180…180', () => {
    expect(tappedPosition(-50, 190)).toEqual({ lat: -50, lng: -170 });
    expect(tappedPosition(-50, -190)).toEqual({ lat: -50, lng: 170 });
    expect(tappedPosition(10, 540)).toEqual({ lat: 10, lng: -180 });
  });

  it('clamps the latitude to the poles and never returns -0', () => {
    expect(tappedPosition(-91, 0)).toEqual({ lat: -90, lng: 0 });
    expect(Object.is(tappedPosition(-0.000001, -0.000001).lng, 0)).toBe(true);
  });
});
