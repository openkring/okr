import { describe, expect, it } from 'vitest';
import { GUEST_LIST_VIEW_KEY, guestListViewOf, guestPageModel, GuestPageInput } from './journal-guest-page.util';

const fp = (key: string, date: string, pos?: [number, number], plannedStopKey?: string) => ({
  key, title: `T ${key}`, placeName: `Ort ${key}`, date, time: '10:00', ...(pos ? { latitude: pos[0], longitude: pos[1] } : {}), ...(plannedStopKey ? { plannedStopKey } : {}),
});
const stop = (key: string, lat: number, lng: number, state: 'visited' | 'skipped' | 'ahead') => ({ key, placeName: `P ${key}`, latitude: lat, longitude: lng, startDate: '20270105', state });

describe('guestPageModel (1.234)', () => {
  it('a plan-only view: no stops, the whole plan ahead, the next stop is plan stop 1, no current position', () => {
    const view: GuestPageInput = { footprints: [], plan: [stop('a', 1, 10, 'ahead'), stop('b', 2, 20, 'ahead')] };
    const m = guestPageModel(view, () => undefined);
    expect(m.stops).toEqual([]);
    expect(m.planAhead.map((s) => [s.key, s.lat, s.lng, s.title])).toEqual([['a', 1, 10, 'P a'], ['b', 2, 20, 'P b']]);
    expect(m.plan.ahead).toEqual([[10, 1], [20, 2]]); // [lng, lat] for the flyover
    expect(m.plan.behind).toEqual([[10, 1], [20, 2]]);
    expect(m.next?.key).toBe('a');
    expect(m.current).toBeUndefined();
  });

  it('a view without a plan (an older server): no plan at all', () => {
    const m = guestPageModel({ footprints: [fp('f1', '20270101', [47, 8])] }, () => 'thumb.jpg');
    expect(m.stops.map((s) => [s.key, s.thumb])).toEqual([['f1', 'thumb.jpg']]);
    expect(m.planAhead).toEqual([]);
    expect(m.plan).toEqual({ behind: [], ahead: [], stops: [] });
    expect(m.next).toBeUndefined();
  });

  it('current is the latest footprint with a position; the plan ahead continues from it', () => {
    const view: GuestPageInput = {
      footprints: [fp('f1', '20270101', [47, 8], 'a'), fp('f2', '20270102', [48, 9]), fp('f3', '20270103')],
      plan: [stop('s', 46.5, 7.5, 'skipped'), stop('a', 47, 8, 'visited'), stop('b', 49, 10, 'ahead')],
    };
    const m = guestPageModel(view, () => undefined);
    expect(m.current).toEqual({ key: 'f2', label: 'Ort f2', lat: 48, lng: 9, date: '20270102' });
    expect(m.planAhead.map((s) => s.key)).toEqual(['b']);
    expect(m.plan.ahead).toEqual([[9, 48], [10, 49]]);
    expect(m.plan.stops.map((s) => [s.key, s.skipped])).toEqual([['s', true], ['a', false], ['b', false]]);
    expect(m.next?.key).toBe('b');
  });

  it('a planned stop carries its dates, transport and note for the guest\'s card (final review)', () => {
    const view: GuestPageInput = {
      footprints: [],
      plan: [{ ...stop('a', 1, 10, 'ahead'), endDate: '20270108', transport: 'ship', note: 'Landung' }],
    };
    const m = guestPageModel(view, () => undefined, { ship: 'Schiff' });
    expect(m.plan.stops[0].detail).toBe('05.01.–08.01. · Schiff · Landung');
  });

  it('a place-less footprint is named by its title', () => {
    const m = guestPageModel({ footprints: [{ ...fp('f1', '20270101', [47, 8]), placeName: '' }] }, () => undefined);
    expect(m.current?.label).toBe('T f1');
  });
});

describe('guestListViewOf', () => {
  it('reads the stored choice, cards by default', () => {
    expect(GUEST_LIST_VIEW_KEY).toBe('okr.journal.guest.view');
    expect(guestListViewOf('list')).toBe('list');
    expect(guestListViewOf('cards')).toBe('cards');
    expect(guestListViewOf(null)).toBe('cards');
    expect(guestListViewOf('grid')).toBe('cards');
  });
});
