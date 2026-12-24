import { describe, expect, it } from 'vitest';

import { mayManageExternalCalendar, refreshTooSoon, validateCalendarKeyInput, validateSubscribeInput } from './external-feed';

describe('mayManageExternalCalendar', () => {
  it('admin may manage any calendar', () => {
    expect(mayManageExternalCalendar({ admin: true }, 'tenant', false)).toBe(true);
    expect(mayManageExternalCalendar({ admin: true }, 'group.x', false)).toBe(true);
  });

  it('privileged may manage any calendar', () => {
    expect(mayManageExternalCalendar({ privileged: true }, 'tenant', false)).toBe(true);
    expect(mayManageExternalCalendar({ privileged: true }, 'org.scs', false)).toBe(true);
  });

  it('a group admin may manage the calendar of the group', () => {
    expect(mayManageExternalCalendar({ registered: true }, 'group.x', true)).toBe(true);
  });

  it('a group admin may not manage a tenant calendar', () => {
    expect(mayManageExternalCalendar({ registered: true }, 'tenant', true)).toBe(false);
    expect(mayManageExternalCalendar({ registered: true }, 'org.scs', true)).toBe(false);
  });

  it('a registered member may not manage anything', () => {
    expect(mayManageExternalCalendar({ registered: true }, 'group.x', false)).toBe(false);
    expect(mayManageExternalCalendar({ registered: true }, 'tenant', false)).toBe(false);
    expect(mayManageExternalCalendar(undefined, 'tenant', false)).toBe(false);
  });
});

describe('validateSubscribeInput', () => {
  const ok = { url: 'https://example.org/cal.ics', name: '  Regatten  ', owner: 'tenant', isPublic: true };

  it('accepts a tenant and a group owner and trims the name', () => {
    expect(validateSubscribeInput(ok)).toEqual({ ...ok, name: 'Regatten' });
    expect(validateSubscribeInput({ ...ok, owner: 'group.g1' })?.owner).toBe('group.g1');
  });

  it('refuses malformed input', () => {
    expect(validateSubscribeInput(null)).toBeUndefined();
    expect(validateSubscribeInput({ ...ok, url: 7 })).toBeUndefined();
    expect(validateSubscribeInput({ ...ok, url: 'x'.repeat(2049) })).toBeUndefined();
    expect(validateSubscribeInput({ ...ok, name: '   ' })).toBeUndefined();
    expect(validateSubscribeInput({ ...ok, name: 'x'.repeat(1000) })).toBeUndefined();
    expect(validateSubscribeInput({ ...ok, owner: 'org.scs' })).toBeUndefined();
    expect(validateSubscribeInput({ ...ok, owner: 'group.' })).toBeUndefined();
    expect(validateSubscribeInput({ ...ok, owner: 'group.a/b' })).toBeUndefined();
    expect(validateSubscribeInput({ ...ok, owner: 'group.a.b' })).toBeUndefined();
    expect(validateSubscribeInput({ ...ok, isPublic: 'yes' })).toBeUndefined();
  });
});

describe('validateCalendarKeyInput', () => {
  it('accepts a document id only', () => {
    expect(validateCalendarKeyInput({ calendarKey: 'abc' })).toBe('abc');
    expect(validateCalendarKeyInput({ calendarKey: '' })).toBeUndefined();
    expect(validateCalendarKeyInput({ calendarKey: 'a/b' })).toBeUndefined();
    expect(validateCalendarKeyInput({ calendarKey: '..' })).toBeUndefined();
    expect(validateCalendarKeyInput({})).toBeUndefined();
  });
});

describe('refreshTooSoon', () => {
  const now = new Date('2026-12-24T10:00:00.000Z'); // 11:00 in Zurich
  it('refuses within 5 minutes of the last successful sync', () => {
    expect(refreshTooSoon('20261224105800', now)).toBe(true);
  });
  it('allows after 5 minutes, and when never synced', () => {
    expect(refreshTooSoon('20261224105400', now)).toBe(false);
    expect(refreshTooSoon('', now)).toBe(false);
    expect(refreshTooSoon(undefined, now)).toBe(false);
  });
});
