import { describe, expect, it } from 'vitest';

import {
  buildSubscribedCalendar, isLiveGroupOfTenant, mayManageExternalCalendar, refreshTooSoon, sourceDisplayUrl, validateCalendarKeyInput, validateSubscribeInput,
} from './external-feed';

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

describe('sourceDisplayUrl (S1)', () => {
  it('keeps only the origin, never path, query or fragment', () => {
    expect(sourceDisplayUrl('https://feeds.example.org/private/token123/cal.ics?key=s3cret#x')).toBe('https://feeds.example.org/…');
  });
});

describe('buildSubscribedCalendar (S1)', () => {
  const url = 'https://feeds.example.org/private/token123/cal.ics?key=s3cret';
  const input = { url, name: 'Regatten', owner: 'tenant', isPublic: false };

  it('puts the full address only into the functions-only source doc', () => {
    const { calendar, source } = buildSubscribedCalendar(input, url, 'scs', '');
    expect(calendar['sourceUrl']).toBe('https://feeds.example.org/…');
    expect(JSON.stringify(calendar)).not.toContain('token123');
    expect(JSON.stringify(calendar)).not.toContain('s3cret');
    expect(source).toEqual({ url, tenants: ['scs'] });
  });

  it('is a calendar of the caller tenant, owned by its org or the group', () => {
    const t = buildSubscribedCalendar(input, url, 'scs', '').calendar;
    expect(t).toMatchObject({ tenants: ['scs'], owner: 'org.scs', name: 'Regatten', title: 'Regatten', isPublic: false, isArchived: false, sourceState: '' });
    expect(t['okey']).toBeUndefined();
    expect(buildSubscribedCalendar(input, url, 'scs', 'g1').calendar['owner']).toBe('group.g1');
  });
});

describe('isLiveGroupOfTenant (M2)', () => {
  it('needs an existing, not archived group of the tenant', () => {
    expect(isLiveGroupOfTenant({ tenants: ['scs'] }, 'scs')).toBe(true);
    expect(isLiveGroupOfTenant({ tenants: ['scs'], isArchived: true }, 'scs')).toBe(false);
    expect(isLiveGroupOfTenant({ tenants: ['kring'] }, 'scs')).toBe(false);
    expect(isLiveGroupOfTenant(undefined, 'scs')).toBe(false);
  });
});
