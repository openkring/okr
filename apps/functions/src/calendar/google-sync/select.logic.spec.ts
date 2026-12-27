import { describe, expect, it } from 'vitest';
import { CalEventModel } from '@okr/shared-models';

import { isEventInView, SyncContext } from './select.logic';

const ctx: SyncContext = {
  tenantId: 't1', personKey: 'p1', allowedCalendarKeys: ['c1'], invitedEventKeys: [],
  from: '20261001', to: '20271231',
};

const event = (patch: Partial<CalEventModel> = {}): CalEventModel =>
  ({ ...new CalEventModel('t1'), okey: 'e1', startDate: '20270105', calendars: ['c1'], ...patch });

const person = (key: string) => ({ key, name1: 'A', name2: 'B', label: '', modelType: 'person' as const, type: '', subType: '' });
const personal = (organiser: string) => event({ calendars: [], responsiblePersons: [person(organiser)] });

describe('isEventInView', () => {
  it('takes an event of an allowed calendar of the own tenant only', () => {
    expect(isEventInView(event(), ctx)).toBe(true);
    expect(isEventInView(event({ tenants: ['t2'] }), ctx)).toBe(false);
  });

  it('takes a foreign calendar only for an attendee or invitee', () => {
    const e = event({ calendars: ['c2'] });
    expect(isEventInView(e, ctx)).toBe(false);
    expect(isEventInView({ ...e, attendees: [{ person: person('p1'), state: 'invited' }] }, ctx)).toBe(true);
    expect(isEventInView(e, { ...ctx, invitedEventKeys: ['e1'] })).toBe(true);
  });

  it('takes a personal event only for its organiser or invitee', () => {
    expect(isEventInView(personal('p1'), ctx)).toBe(true);
    expect(isEventInView(personal('p2'), ctx)).toBe(false);
  });

  it('never takes another tenant event, even when invited', () => {
    expect(isEventInView(event({ tenants: ['t2'] }), { ...ctx, invitedEventKeys: ['e1'] })).toBe(false);
  });

  it('matches no attendee without a person key', () => {
    const e = event({ calendars: ['c2'], attendees: [{ person: person(''), state: 'accepted' }] });
    expect(isEventInView(e, { ...ctx, personKey: '' })).toBe(false);
  });

  it.each<[string, Partial<CalEventModel>]>([
    ['proposed', { state: 'proposed' }],
    ['archived', { isArchived: true }],
    ['poll column', { columnLabel: 'x' }],
    ['before the window', { startDate: '20260930' }],
    ['after the window', { startDate: '20280101' }],
    ['without a date', { startDate: '' }],
  ])('drops an event: %s', (_name, patch) => {
    expect(isEventInView(event(patch), ctx)).toBe(false);
  });

  it('keeps cancelled and imported events', () => {
    expect(isEventInView(event({ state: 'cancelled' }), ctx)).toBe(true);
    expect(isEventInView(event({ externalUid: 'x' }), ctx)).toBe(true);
  });
});
