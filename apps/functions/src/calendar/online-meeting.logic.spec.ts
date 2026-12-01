import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decideGuestMeetingAccess, decideOnlineMeetingAccess, guestPassName, isValidCalEventKey, onlineMeetingRoomName, passExpiry, signJitsiJwt, type GuestMeetingFacts, type OnlineMeetingFacts } from './online-meeting.logic';

const EVENT = {
  tenants: ['scs'],
  isOnlineMeeting: true,
  startDate: '20261201',
  startTime: '1900',
  durationMinutes: 60,
  fullDay: false,
  attendees: [] as { person: { key: string } }[],
  responsiblePersons: [] as { key: string }[],
};

function facts(over: Partial<OnlineMeetingFacts> = {}): OnlineMeetingFacts {
  return {
    event: { ...EVENT },
    videoOn: true,
    callerTenants: ['scs'],
    personKey: 'p1',
    isAdmin: false,
    isCalendarGroupMember: false,
    meetings: [],
    now: '20261201190000',
    ...over,
  };
}

const ev = (o: Record<string, unknown>) => ({ ...EVENT, ...o }) as OnlineMeetingFacts['event'];
const refused = (f: OnlineMeetingFacts) => {
  const r = decideOnlineMeetingAccess(f);
  return r.granted ? 'granted' : r.reason;
};

describe('decideOnlineMeetingAccess refusals', () => {
  it('no event', () => expect(refused(facts({ event: undefined }))).toBe('not-found'));
  it('archived', () => expect(refused(facts({ event: ev({ isArchived: true }) }))).toBe('not-found'));
  it('video block off', () => expect(refused(facts({ videoOn: false }))).toBe('not-enabled'));
  it('foreign tenant', () => expect(refused(facts({ callerTenants: ['kring'] }))).toBe('not-found'));
  it('cancelled', () => expect(refused(facts({ event: ev({ state: 'cancelled' }) }))).toBe('cancelled'));
  it('not online', () => expect(refused(facts({ event: ev({ isOnlineMeeting: false }) }))).toBe('not-online'));
  it('flag missing', () => expect(refused(facts({ event: ev({ isOnlineMeeting: undefined }) }))).toBe('not-online'));
  it('too early with opensAt', () => {
    const r = decideOnlineMeetingAccess(facts({ now: '20261201184400' }));
    expect(r).toEqual({ granted: false, reason: 'too-early', opensAt: '20261201184500' });
  });
  it('over', () => expect(refused(facts({ now: '20261201203100' }))).toBe('over'));
  it('full-day', () => expect(refused(facts({ event: ev({ fullDay: true }) }))).toBe('not-online'));
  it('not-enabled wins over not-found tenant', () => expect(refused(facts({ videoOn: false, callerTenants: ['x'] }))).toBe('not-enabled'));
  it('empty personKey', () => expect(refused(facts({ personKey: '', isCalendarGroupMember: true }))).toBe('not-member'));
  it('no source', () => expect(refused(facts())).toBe('not-member'));
});

describe('decideOnlineMeetingAccess grants', () => {
  const g = (f: OnlineMeetingFacts) => decideOnlineMeetingAccess(f);
  it('RF: one shared tenant is enough', () => {
    expect(refused(facts({ callerTenants: ['kring', 'scs'], isAdmin: true }))).toBe('granted');
  });
  it('attendee, moderator false, any state', () => {
    const e = ev({ attendees: [{ person: { key: 'p1' }, state: 'declined' }] });
    expect(g(facts({ event: e }))).toMatchObject({ granted: true, moderator: false });
  });
  it('responsible person is moderator', () => {
    expect(g(facts({ event: ev({ responsiblePersons: [{ key: 'p1' }] }) }))).toMatchObject({ granted: true, moderator: true });
  });
  it('calendar group member is not moderator', () => {
    expect(g(facts({ isCalendarGroupMember: true }))).toMatchObject({ granted: true, moderator: false });
  });
  it('meeting group member is not moderator', () => {
    const m = { isGroupMember: true, chairKey: 'c', secretaryKey: 's', attendeeKeys: [] };
    expect(g(facts({ meetings: [m] }))).toMatchObject({ granted: true, moderator: false });
  });
  it('chair and secretary are moderators', () => {
    const m = { isGroupMember: false, chairKey: 'p1', secretaryKey: '', attendeeKeys: [] };
    expect(g(facts({ meetings: [m] }))).toMatchObject({ granted: true, moderator: true });
    expect(g(facts({ meetings: [{ ...m, chairKey: '', secretaryKey: 'p1' }] }))).toMatchObject({ granted: true, moderator: true });
  });
  it('meeting attendee is not moderator', () => {
    const m = { isGroupMember: false, chairKey: 'c', secretaryKey: 's', attendeeKeys: ['p1'] };
    expect(g(facts({ meetings: [m] }))).toMatchObject({ granted: true, moderator: false });
  });
  it('admin is moderator', () => expect(g(facts({ isAdmin: true }))).toMatchObject({ granted: true, moderator: true }));
  it('returns the window', () => {
    expect(g(facts({ isAdmin: true }))).toMatchObject({ window: { opensAt: '20261201184500', closesAt: '20261201203000' } });
  });
  it('admin still needs a shared tenant', () => expect(refused(facts({ isAdmin: true, callerTenants: ['kring'] }))).toBe('not-found'));
});

describe('onlineMeetingRoomName', () => {
  it('has the shape and is stable', () => {
    const n = onlineMeetingRoomName('scs', 'ev1', 's');
    expect(n).toMatch(/^scs-[0-9a-f]{16}$/);
    expect(onlineMeetingRoomName('scs', 'ev1', 's')).toBe(n);
  });
  it('differs by event and secret', () => {
    expect(onlineMeetingRoomName('scs', 'ev2', 's')).not.toBe(onlineMeetingRoomName('scs', 'ev1', 's'));
    expect(onlineMeetingRoomName('scs', 'ev1', 't')).not.toBe(onlineMeetingRoomName('scs', 'ev1', 's'));
  });
});

describe('signJitsiJwt', () => {
  const input = { room: 'scs-abc', personKey: 'p1', name: 'Anna Muster', moderator: true, nbf: 1000, exp: 2000 };
  const jwt = signJitsiJwt(input, 'sec');
  const [h, p, s] = jwt.split('.');
  const dec = (x: string) => JSON.parse(Buffer.from(x, 'base64url').toString('utf8'));

  it('has three base64url parts', () => {
    expect(jwt.split('.')).toHaveLength(3);
    expect(jwt).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  });
  it('header', () => expect(dec(h)).toEqual({ alg: 'HS256', typ: 'JWT' }));
  it('payload', () => {
    expect(dec(p)).toEqual({
      iss: 'kring',
      aud: 'kring',
      sub: 'meet.kring.ch',
      room: 'scs-abc',
      nbf: 1000,
      exp: 2000,
      context: { user: { id: 'p1', name: 'Anna Muster', moderator: true } },
    });
  });
  it('signature verifies', () => {
    expect(s).toBe(createHmac('sha256', 'sec').update(`${h}.${p}`).digest('base64url'));
  });
});

describe('passExpiry', () => {
  it('ends with the join window when that is within 6 h', () => {
    expect(passExpiry(1000, '20261129190000', '20261129203000')).toBe(1000 + 90 * 60);
  });
  it('is capped at 6 h from now', () => {
    expect(passExpiry(1000, '20261129190000', '20261130190000')).toBe(1000 + 6 * 3600);
  });
});

describe('isValidCalEventKey', () => {
  it('accepts an okey', () => expect(isValidCalEventKey('AbC123_-xyz')).toBe(true));
  it('accepts a dot or colon inside', () => { expect(isValidCalEventKey('a.b:c')).toBe(true); });
  it.each(['', 'a/b', 'evt/comments/c1', '.', '..', 'a'.repeat(1501)])('rejects %j', (k) => expect(isValidCalEventKey(k)).toBe(false));
  it.each([undefined, null, 5, {}])('rejects non-string %j', (k) => expect(isValidCalEventKey(k)).toBe(false));
});

describe('decideGuestMeetingAccess', () => {
  const gf = (over: Partial<GuestMeetingFacts> = {}): GuestMeetingFacts => ({
    invitation: { tenants: ['scs'] },
    event: { tenants: ['scs'], isOnlineMeeting: true, startDate: '20261201', startTime: '1900', durationMinutes: 60, fullDay: false },
    videoOn: true,
    now: '20261201190000',
    ...over,
  });
  const gev = (o: Record<string, unknown>) => ({ ...gf().event, ...o }) as GuestMeetingFacts['event'];
  const gr = (f: GuestMeetingFacts) => {
    const r = decideGuestMeetingAccess(f);
    return r.granted ? 'granted' : r.reason;
  };
  it('invitation missing', () => expect(gr(gf({ invitation: undefined }))).toBe('gone'));
  it('invitation archived', () => expect(gr(gf({ invitation: { tenants: ['scs'], isArchived: true } }))).toBe('gone'));
  it('gone wins over missing event', () => expect(gr(gf({ invitation: undefined, event: undefined }))).toBe('gone'));
  it('event missing', () => expect(gr(gf({ event: undefined }))).toBe('not-found'));
  it('event archived', () => expect(gr(gf({ event: gev({ isArchived: true }) }))).toBe('not-found'));
  it('event of another tenant', () => expect(gr(gf({ invitation: { tenants: ['kring'] } }))).toBe('not-found'));
  it('invitation without tenants', () => expect(gr(gf({ invitation: {} }))).toBe('not-found'));
  it('video off', () => expect(gr(gf({ videoOn: false }))).toBe('not-enabled'));
  it('cancelled', () => expect(gr(gf({ event: gev({ state: 'cancelled' }) }))).toBe('cancelled'));
  it('not online', () => expect(gr(gf({ event: gev({ isOnlineMeeting: false }) }))).toBe('not-online'));
  it('all-day', () => expect(gr(gf({ event: gev({ fullDay: true }) }))).toBe('not-online'));
  it('too early with opensAt', () => {
    expect(decideGuestMeetingAccess(gf({ now: '20261201184400' }))).toEqual({ granted: false, reason: 'too-early', opensAt: '20261201184500' });
  });
  it('over', () => expect(gr(gf({ now: '20261201203100' }))).toBe('over'));
  it('inside window: granted with window', () => {
    const r = decideGuestMeetingAccess(gf());
    expect(r.granted).toBe(true);
    if (r.granted) expect(r.window.opensAt).toBe('20261201184500');
  });
  it('join inside window on the day after start', () => {
    const f = gf({ event: gev({ startTime: '2330', durationMinutes: 90 }), now: '20261202003000' });
    expect(gr(f)).toBe('granted');
  });
});

describe('guestPassName', () => {
  it('full name', () => expect(guestPassName('Anna', 'Muster')).toBe('Anna Muster (Gast)'));
  it('first only', () => expect(guestPassName('Anna', '')).toBe('Anna (Gast)'));
  it('empty', () => expect(guestPassName('', '')).toBe('Gast'));
  it('whitespace', () => expect(guestPassName(' ', '  ')).toBe('Gast'));
});
