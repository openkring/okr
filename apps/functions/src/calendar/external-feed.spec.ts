import { describe, expect, it, vi } from 'vitest';
import { logger } from 'firebase-functions/v2';
import { HttpsError } from 'firebase-functions/v2/https';

import {
  buildSubscribedCalendar, planUnsubscribeEvents, runFirstSync, isLiveGroupOfTenant, mayManageExternalCalendar, refreshTooSoon, sourceDisplayUrl, validateCalendarKeyInput, validateSubscribeInput,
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

describe('runFirstSync (X3, Ruling 23)', () => {
  it('returns the sync result unchanged', async () => {
    await expect(runFirstSync('example.org', async () => ({ written: 3 }))).resolves.toEqual({ written: 3 });
  });

  it('turns any throw into internal / http-error and logs only host and code', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const boom = Object.assign(new Error('secret https://user:pw@example.org/feed.ics'), { code: 'ECONNRESET' });
    const err = await runFirstSync('example.org', async () => { throw boom; }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpsError);
    expect((err as HttpsError).code).toBe('internal');
    expect((err as HttpsError).message).toBe('http-error');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][1]).toEqual({ host: 'example.org', code: 'ECONNRESET' });
    expect(JSON.stringify(warn.mock.calls[0])).not.toContain('secret');
    warn.mockRestore();
  });
});

describe('planUnsubscribeEvents (F1)', () => {
  const ev = (okey: string, over: Record<string, unknown> = {}) =>
    ({ okey, externalUid: '', isArchived: false, tenants: ['scs'], calendars: ['cal1'], ...over });

  it('archives the imported events of the tenant', () => {
    const plan = planUnsubscribeEvents([ev('a', { externalUid: 'u1' })], 'cal1', 'scs');
    expect(plan.archive).toEqual([{ okey: 'a', patch: { isArchived: true } }]);
    expect(plan.detach).toEqual([]);
  });

  it('detaches the calendar from a manual event that keeps another calendar', () => {
    const plan = planUnsubscribeEvents([ev('m', { calendars: ['cal1', 'club'] })], 'cal1', 'scs');
    expect(plan).toEqual({ archive: [], detach: ['m'], leftAlone: 0 });
  });

  it('never archives a manual event: one with only this calendar is left as is and counted', () => {
    const plan = planUnsubscribeEvents([ev('m')], 'cal1', 'scs');
    expect(plan).toEqual({ archive: [], detach: [], leftAlone: 1 });
  });

  it('ignores archived events and events of other tenants', () => {
    const plan = planUnsubscribeEvents([
      ev('a', { externalUid: 'u1', isArchived: true }),
      ev('m', { isArchived: true, calendars: ['cal1', 'club'] }),
      ev('x', { externalUid: 'u2', tenants: ['p13'] }),
      ev('y', { tenants: ['p13'], calendars: ['cal1', 'club'] }),
    ], 'cal1', 'scs');
    expect(plan).toEqual({ archive: [], detach: [], leftAlone: 0 });
  });
});
