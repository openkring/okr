import { AttendanceEntry, Attendee, AvatarInfo, CalEventModel, CategoryItemModel, CategoryListModel, InvitationState } from '@okr/shared-models';
import * as coreUtils from '@okr/shared-util-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyAttendanceFor, ATTENDANCE_FIELDS, grantorAttendOptions, newCalEvent, stampActedBy, isTripCalevent, confirmedOccurrences, resetAttendance, withoutAttendance, withoutCourseFields, addInvitedAttendee, removeInvitedAttendee, bestScheduleColumn, buildCalEventLink, canAttendCalevent, isCaleventAttendee, buildSchedulePollLink, convertCalEventToFullCalendar, formatDurationLabel, formatScheduleCloseMessage, formatSchedulePollInviteMessage, getCalEventCssClass, getCaleventGroupKey, getCaleventIndex, getPublicCaleventIndex, getSeriesUpdateFields, isCaleventInView, isCalEvent, isFullDayEvent, isAttendanceClosed, isPastCalevent, isPersonalCalendarName, isPersonalCalevent, isCaleventFull, groupAttendeesForEmail, isSchedulePoll, resolveCalendars, mayJoinOpenCalevent, mergeAttendee, nextInvitationState, planSeriesReconcile, splitAttendees, toInvitationState, resetExternalOrigin, getWrittenCountLabel } from './calevent.util';

// Mock shared utility functions
vi.mock('@okr/shared-util-core', async importOriginal => {
  const actual = await importOriginal<typeof coreUtils>();
  return {
    ...actual,
    getTodayStr: vi.fn(),
    getIsoDateTime: vi.fn(),
    isType: vi.fn(),
  };
});

/**
 * 'maybe' left InvitationState on 2026-09-14 (no user-facing path ever offered it). Documents
 * written before that still hold it, so the folding behaviour stays under test — the cast is the
 * point, not an oversight.
 */
const LEGACY_MAYBE = 'maybe' as InvitationState;

describe('CalEvent Utils', () => {
  const mockGetTodayStr = vi.mocked(coreUtils.getTodayStr);
  const mockGetIsoDateTime = vi.mocked(coreUtils.getIsoDateTime);
  const mockIsType = vi.mocked(coreUtils.isType);

  const tenantId = 'tenant-1';
  let baseCalEvent: CalEventModel;

  const modelType: 'person' | 'org' = 'person';

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetTodayStr.mockReturnValue('20250903');

    baseCalEvent = new CalEventModel(tenantId);
    baseCalEvent.okey = 'event-1';
    baseCalEvent.name = 'Test Event';
    baseCalEvent.type = 'socialEvent';
    baseCalEvent.startDate = '20251010';
    baseCalEvent.startTime = '10:00';
    baseCalEvent.durationMinutes = 60;
  });

  describe('isTripCalevent', () => {
    it('is true for the travel type only', () => {
      expect(isTripCalevent({ type: 'travel' })).toBe(true);
      expect(isTripCalevent({ type: 'training' })).toBe(false);
    });
  });

  describe('isPersonalCalevent', () => {
    it('returns true when the event belongs to no calendar', () => {
      baseCalEvent.calendars = [];
      expect(isPersonalCalevent(baseCalEvent)).toBe(true);
    });

    it('returns false when the event belongs to a calendar', () => {
      baseCalEvent.calendars = ['scs'];
      expect(isPersonalCalevent(baseCalEvent)).toBe(false);
    });

    it('treats a legacy doc without calendars as personal', () => {
      expect(isPersonalCalevent({ ...baseCalEvent, calendars: undefined } as unknown as CalEventModel)).toBe(true);
    });
  });

  describe('isPersonalCalendarName', () => {
    it('accepts the personal calendars', () => {
      expect(isPersonalCalendarName('personal')).toBe(true);
      expect(isPersonalCalendarName('my')).toBe(true);
    });

    it('rejects shared calendars', () => {
      expect(isPersonalCalendarName('all')).toBe(false);
      expect(isPersonalCalendarName('scs')).toBe(false);
      expect(isPersonalCalendarName('')).toBe(false);
    });
  });

  describe('resolveCalendars', () => {
    it('maps the view names onto the tenant-wide calendar', () => {
      expect(resolveCalendars('all', 'elab')).toEqual(['elab']);
      expect(resolveCalendars('my', 'elab')).toEqual(['elab']);
      expect(resolveCalendars('my/c-calevents', 'elab')).toEqual(['elab']);
      expect(resolveCalendars('', 'elab')).toEqual(['elab']);
      expect(resolveCalendars(undefined, 'elab')).toEqual(['elab']);
    });

    it('never stores a view name as a calendar key', () => {
      expect(resolveCalendars('all', 'elab')).not.toContain('all');
      expect(resolveCalendars('my', 'elab')).not.toContain('my');
    });

    it('keeps an explicit calendar key', () => {
      expect(resolveCalendars('auditors', 'scs')).toEqual(['auditors']);
      expect(resolveCalendars('Trainerteam', 'scs')).toEqual(['Trainerteam']);
    });

    it('resolves the personal view to no calendar at all', () => {
      expect(resolveCalendars('personal', 'elab')).toEqual([]);
      expect(isPersonalCalevent({ ...baseCalEvent, calendars: resolveCalendars('personal', 'elab') })).toBe(true);
    });
  });

  describe('isCalEvent', () => {
    it('should return true if isType returns true', () => {
      mockIsType.mockReturnValue(true);
      expect(isCalEvent(baseCalEvent, tenantId)).toBe(true);
      expect(mockIsType).toHaveBeenCalledWith(baseCalEvent, expect.any(CalEventModel));
    });

    it('should return false if isType returns false', () => {
      mockIsType.mockReturnValue(false);
      expect(isCalEvent({}, tenantId)).toBe(false);
    });
  });

  describe('isFullDayEvent', () => {
    it('should return true for an event with no start time', () => {
      baseCalEvent.startTime = '';
      expect(isFullDayEvent(baseCalEvent)).toBe(true);
    });

    it('should return false for an event with a start time', () => {
      baseCalEvent.startTime = '09:00';
      expect(isFullDayEvent(baseCalEvent)).toBe(false);
    });
  });

  describe('convertCalEventToFullCalendar', () => {
    it('should convert a full-day event correctly', () => {
      baseCalEvent.startTime = '';
      baseCalEvent.startDate = '2025-01-01';
      const fcEvent = convertCalEventToFullCalendar(baseCalEvent);
      // Single-day all-day event: `end` is omitted (FullCalendar's all-day end is exclusive,
      // so end === start would render zero-length; no end defaults to a 1-day span).
      expect(fcEvent).toEqual({
        title: 'Test Event',
        start: '2025-01-01',
        allDay: true,
      });
    });

    it('should convert a timed event correctly', () => {
      mockGetIsoDateTime
        .mockReturnValueOnce('2025-10-10T10:00:00') // for start
        .mockReturnValueOnce('2025-10-10T11:00:00'); // for end

      const fcEvent = convertCalEventToFullCalendar(baseCalEvent);

      expect(mockGetIsoDateTime).toHaveBeenCalledWith('20251010', '10:00');
      expect(mockGetIsoDateTime).toHaveBeenCalledWith('20251010', '11:00');
      expect(fcEvent).toEqual({
        title: 'Test Event',
        start: '2025-10-10T10:00:00',
        end: '2025-10-10T11:00:00',
        allDay: false,
      });
    });
  });
});

describe('isSchedulePoll', () => {
  it('returns true when at least one event has state proposed', () => {
    const e1 = new CalEventModel('t1');
    const e2 = new CalEventModel('t1');
    e1.state = 'proposed';
    expect(isSchedulePoll([e1, e2])).toBe(true);
  });

  it('returns false when no events are proposed', () => {
    const e = new CalEventModel('t1');
    e.state = 'definitive';
    expect(isSchedulePoll([e])).toBe(false);
  });

  it('returns false for empty array', () => {
    expect(isSchedulePoll([])).toBe(false);
  });
});

describe('getCalEventCssClass', () => {
  it('returns state-proposed for proposed', () => {
    expect(getCalEventCssClass('proposed')).toBe('state-proposed');
  });

  it('returns state-provisional for provisional', () => {
    expect(getCalEventCssClass('provisional')).toBe('state-provisional');
  });

  it('returns empty string for definitive', () => {
    expect(getCalEventCssClass('definitive')).toBe('');
  });

  it('returns state-cancelled for cancelled', () => {
    expect(getCalEventCssClass('cancelled')).toBe('state-cancelled');
  });
});

describe('formatScheduleCloseMessage', () => {
  it('formats message with event name and date', () => {
    const msg = formatScheduleCloseMessage('Vereins-Ausflug', ['20250622']);
    expect(msg).toContain('✅ Vereins-Ausflug');
    expect(msg).toContain('Termin:');
  });

  it('appends author message when provided', () => {
    const msg = formatScheduleCloseMessage('Ausflug', ['20250622'], 'Freue mich!');
    expect(msg).toContain('Freue mich!');
  });

  it('omits blank author message', () => {
    const msg = formatScheduleCloseMessage('Ausflug', ['20250622'], '  ');
    expect(msg.split('\n')).toHaveLength(2);
  });

  // multi-date close: every confirmed date is listed, one per line, chronologically
  it('lists every date on its own line and pluralises the label', () => {
    const msg = formatScheduleCloseMessage('Training', ['20250916', '20250912']);
    const lines = msg.split('\n');
    expect(lines[0]).toBe('✅ Training');
    expect(lines[1]).toContain('Termine:');
    expect(lines).toHaveLength(4);
  });

  it('sorts the dates chronologically regardless of pick order', () => {
    const msg = formatScheduleCloseMessage('Training', ['20250916', '20250912']);
    expect(msg.indexOf('12.09.2025')).toBeLessThan(msg.indexOf('16.09.2025'));
  });

  it('keeps the author message last when several dates are confirmed', () => {
    const msg = formatScheduleCloseMessage('Training', ['20250912', '20250916'], 'Bis dann!');
    expect(msg.split('\n').at(-1)).toBe('Bis dann!');
  });

  it('returns just the name when no date was confirmed', () => {
    expect(formatScheduleCloseMessage('Training', [])).toBe('✅ Training');
  });
});

describe('isPastCalevent', () => {
  const event = (startDate: string, endDate = ''): CalEventModel =>
    ({ ...new CalEventModel('t1'), startDate, endDate });

  it('is past when startDate is before today', () => {
    expect(isPastCalevent(event('20200101'))).toBe(true);
  });

  it('is not past for a future event', () => {
    expect(isPastCalevent(event('20990101'))).toBe(false);
  });

  it('uses endDate for multi-day events', () => {
    expect(isPastCalevent(event('20200101', '20990101'))).toBe(false);
  });

  it('is not past without a date', () => {
    expect(isPastCalevent(event(''))).toBe(false);
  });
});

describe('isAttendanceClosed', () => {
  const event = (over: Partial<CalEventModel> = {}): CalEventModel =>
    ({ ...new CalEventModel('t1'), startDate: '20990101', ...over });

  it('is open on an upcoming, unlocked, definitive event', () => {
    expect(isAttendanceClosed(event())).toBe(false);
  });

  it('is closed on a past event', () => {
    expect(isAttendanceClosed(event({ startDate: '20200101' }))).toBe(true);
  });

  it('is closed on a locked event', () => {
    expect(isAttendanceClosed(event({ isLocked: true }))).toBe(true);
  });

  it('is closed on a cancelled event', () => {
    expect(isAttendanceClosed(event({ state: 'cancelled' }))).toBe(true);
  });
});

describe('resetExternalOrigin', () => {
  it('turns a copy of an imported event into an ordinary one', () => {
    const copy = { ...({ externalUid: 'u' } as CalEventModel), ...resetExternalOrigin() };
    expect(copy.externalUid).toBe('');
  });
});

describe('canAttendCalevent', () => {
  it('is false for an imported event, even with an invitation or an attendee entry', () => {
    expect(canAttendCalevent({ externalUid: 'u' } as CalEventModel, true)).toBe(false);
    expect(canAttendCalevent(event({ externalUid: 'u' }), true, true, true)).toBe(false);
  });

  const event = (over: Partial<CalEventModel> = {}): CalEventModel =>
    ({ ...new CalEventModel('t1'), startDate: '20990101', calendars: ['scs'], ...over });

  it('is never possible on a past event', () => {
    expect(canAttendCalevent(event({ startDate: '20200101' }), true)).toBe(false);
  });

  it('is never possible on a cancelled event, not even with an invitation', () => {
    expect(canAttendCalevent(event({ state: 'cancelled' }), true, true)).toBe(false);
  });

  it('is possible for everybody within the reach of the calendar', () => {
    expect(canAttendCalevent(event(), false, true)).toBe(true);
  });

  it('is possible for an invited person outside that reach', () => {
    expect(canAttendCalevent(event(), true, false)).toBe(true);
  });

  it('is refused for somebody neither in reach nor invited', () => {
    expect(canAttendCalevent(event(), false, false)).toBe(false);
  });

  it('lets an attendee outside the group still answer', () => {
    expect(canAttendCalevent(event(), false, false, true)).toBe(true);
  });

  it('refuses an attendee of a past event', () => {
    expect(canAttendCalevent(event({ startDate: '20200101' }), false, false, true)).toBe(false);
  });

  it('is possible on a personal event (the organiser is neither in reach nor invited)', () => {
    expect(canAttendCalevent(event({ calendars: [] }), false, false)).toBe(true);
  });
});

describe('isCaleventAttendee', () => {
  const withAttendees = (attendees?: CalEventModel['attendees']): CalEventModel =>
    ({ ...new CalEventModel('t1'), attendees });
  const attendee = (key: string, state: 'accepted' | 'declined' | 'invited') =>
    ({ person: { key }, state }) as unknown as NonNullable<CalEventModel['attendees']>[number];

  it('is true when the key is on the list, in any state', () => {
    expect(isCaleventAttendee(withAttendees([attendee('p1', 'declined')]), 'p1')).toBe(true);
  });

  it('is false when the key is absent', () => {
    expect(isCaleventAttendee(withAttendees([attendee('p2', 'accepted')]), 'p1')).toBe(false);
  });

  it('is false without a key', () => {
    expect(isCaleventAttendee(withAttendees([attendee('p1', 'accepted')]), undefined)).toBe(false);
  });

  it('is false when the event has no attendees', () => {
    expect(isCaleventAttendee(withAttendees(undefined), 'p1')).toBe(false);
  });
});

describe('mayJoinOpenCalevent', () => {
  const groupCalendars = ['g1', 'g2'];

  it('lets everybody into an event outside any group calendar', () => {
    expect(mayJoinOpenCalevent(['club'], groupCalendars, [])).toBe(true);
  });

  it('lets a member into their own group calendar', () => {
    expect(mayJoinOpenCalevent(['g1'], groupCalendars, ['g1'])).toBe(true);
  });

  it('keeps a non-member out of a group calendar', () => {
    expect(mayJoinOpenCalevent(['g1'], groupCalendars, ['g2'])).toBe(false);
  });

  it('lets everybody into an event with no calendar at all', () => {
    expect(mayJoinOpenCalevent(undefined, groupCalendars, [])).toBe(true);
  });
});

describe('toInvitationState', () => {
  it('widens it back, with invited reading as pending', () => {
    expect(toInvitationState('invited')).toBe('pending');
    expect(toInvitationState('accepted')).toBe('accepted');
    expect(toInvitationState('declined')).toBe('declined');
  });
});

describe('mergeAttendee', () => {
  const avatar = (key: string): AvatarInfo =>
    ({ key, name1: 'A', name2: 'B', modelType: 'person', type: '', subType: '', label: '' });
  const attendee = (key: string, state: Attendee['state']): Attendee => ({ person: avatar(key), state });

  it('adds an answer nobody wrote yet', () => {
    expect(mergeAttendee([], avatar('me'), 'accepted'))
      .toEqual([{ person: avatar('me'), state: 'accepted' }]);
  });

  it('replaces only my own entry', () => {
    const result = mergeAttendee([attendee('you', 'accepted'), attendee('me', 'accepted')], avatar('me'), 'declined');
    expect(result).toHaveLength(2);
    expect(result.find(a => a.person.key === 'you')?.state).toBe('accepted');
    expect(result.find(a => a.person.key === 'me')?.state).toBe('declined');
  });

  it('removes my entry when I reset the cell to pending', () => {
    const result = mergeAttendee([attendee('you', 'accepted'), attendee('me', 'accepted')], avatar('me'), 'pending');
    expect(result).toEqual([attendee('you', 'accepted')]);
  });

  it('stays a no-op on pending when I never answered', () => {
    expect(mergeAttendee([attendee('you', 'accepted')], avatar('me'), 'pending'))
      .toEqual([attendee('you', 'accepted')]);
  });

  it('keeps a comment but omits an empty one', () => {
    expect(mergeAttendee([], avatar('me'), 'accepted', 'erst ab 19:00')[0].comment).toBe('erst ab 19:00');
    expect(mergeAttendee([], avatar('me'), 'accepted', '')[0].comment).toBeUndefined();
  });

  it('never mutates the input — a transaction may replay it', () => {
    const input = [attendee('me', 'accepted')];
    mergeAttendee(input, avatar('me'), 'declined');
    expect(input).toEqual([attendee('me', 'accepted')]);
  });

  it('tolerates a document whose attendees field was never written', () => {
    expect(mergeAttendee(undefined, avatar('me'), 'accepted')).toHaveLength(1);
  });
});

describe('series reconcile', () => {
  const occurrence = (okey: string, startDate: string): CalEventModel =>
    ({ ...new CalEventModel('t1'), okey, startDate, seriesId: 's1' });

  it('keeps the documents of an unchanged range', () => {
    const affected = [occurrence('s100', '20260601'), occurrence('s101', '20260608')];
    const plan = planSeriesReconcile(affected, ['20260601', '20260608']);
    expect(plan.updates.map(u => [u.event.okey, u.startDate])).toEqual([['s100', '20260601'], ['s101', '20260608']]);
    expect(plan.archives).toEqual([]);
    expect(plan.creates).toEqual([]);
  });

  it('creates the occurrences a longer range adds', () => {
    const affected = [occurrence('s100', '20260601')];
    const plan = planSeriesReconcile(affected, ['20260601', '20260608', '20260615']);
    expect(plan.updates).toHaveLength(1);
    expect(plan.creates).toEqual(['20260608', '20260615']);
    expect(plan.archives).toEqual([]);
  });

  it('archives the occurrences a shorter range drops', () => {
    const affected = [occurrence('s100', '20260601'), occurrence('s101', '20260608'), occurrence('s102', '20260615')];
    const plan = planSeriesReconcile(affected, ['20260601']);
    expect(plan.updates).toHaveLength(1);
    expect(plan.archives.map(e => e.okey)).toEqual(['s101', 's102']);
    expect(plan.creates).toEqual([]);
  });

  it('shifts every occurrence when the series moves', () => {
    const affected = [occurrence('s100', '20260601'), occurrence('s101', '20260608')];
    const plan = planSeriesReconcile(affected, ['20260602', '20260609']);
    expect(plan.updates.map(u => u.startDate)).toEqual(['20260602', '20260609']);
  });

  it('propagates shared fields but never okey, attendees or isArchived', () => {
    const edited: CalEventModel = { ...new CalEventModel('t1'), okey: 's100', name: 'Training', startDate: '20260601',
      attendees: [{ person: { key: 'p1', name1: 'A', name2: 'B', modelType: 'person', type: '', subType: '', label: '' }, state: 'accepted' }] };
    const fields = getSeriesUpdateFields(edited, '20260608', false);
    expect(fields['name']).toBe('Training');
    expect(fields['startDate']).toBe('20260608');
    expect(fields['index']).toContain('20260608');   // index carries the target occurrence's date
    expect(fields).not.toHaveProperty('okey');
    expect(fields).not.toHaveProperty('attendees');
    expect(fields).not.toHaveProperty('isArchived');
    expect(fields).not.toHaveProperty('tenants');
  });

  it('getSeriesUpdateFields moves endDate with each occurrence instead of copying the edited one', () => {
    const edited = Object.assign(new CalEventModel('scs'), { startDate: '20261130', endDate: '20261130', startTime: '07:30', durationMinutes: 120 });
    expect(getSeriesUpdateFields(edited, '20261207', false)['endDate']).toBe('20261207');
    const multiDay = Object.assign(new CalEventModel('scs'), { startDate: '20261130', endDate: '20261202', fullDay: true });
    expect(getSeriesUpdateFields(multiDay, '20261207', false)['endDate']).toBe('20261209');
  });

  it('getSeriesUpdateFields carries isOnlineMeeting', () => {
    const edited: CalEventModel = { ...new CalEventModel('t1'), okey: 's100', name: 'Sitzung', startDate: '20260601', isOnlineMeeting: true };
    expect(getSeriesUpdateFields(edited, '20260608', false)['isOnlineMeeting']).toBe(true);
    const legacy = { ...edited, isOnlineMeeting: undefined } as unknown as CalEventModel;
    expect(getSeriesUpdateFields(legacy, '20260608', false)['isOnlineMeeting']).toBe(false);
  });
});

describe('attendance write helpers', () => {
  const base: CalEventModel = { ...new CalEventModel('t1'), okey: 's100', name: 'Training', startDate: '20261101' };
  const avatar: AvatarInfo = { key: 'p1', name1: 'A', name2: 'B', modelType: 'person', type: '', subType: '', label: '' };
  const entry: AttendanceEntry = { person: avatar, presence: 'present', function: 'participant', by: 'p9', at: '20261101120000' };

  it('getSeriesUpdateFields propagates courseKey when asked to, but no attendance', () => {
    const e = { ...base, courseKey: 'c1', attendance: { p1: entry }, attendanceConfirmedAt: '20261101120000' };
    const f = getSeriesUpdateFields(e, '20261108', true);
    expect(f['courseKey']).toBe('c1');
    for (const k of ATTENDANCE_FIELDS) expect(k in f).toBe(false);
  });
  it('getSeriesUpdateFields leaves courseKey out when asked to', () => {
    const f = getSeriesUpdateFields({ ...base, courseKey: 'c1' }, '20261108', false);
    expect('courseKey' in f).toBe(false);
    expect(f['name']).toBe(base.name);
  });
  it('withoutAttendance drops the three fields and keeps the rest', () => {
    const out = withoutAttendance({ ...base, attendance: { p1: entry }, attendanceConfirmedAt: 'x' });
    for (const k of ATTENDANCE_FIELDS) expect(k in out).toBe(false);
    expect(out.name).toBe(base.name);
  });
  it('withoutAttendance does not mutate its input', () => {
    const input = { ...base, attendance: { p1: entry }, attendanceConfirmedAt: 'x' };
    withoutAttendance(input);
    expect(input.attendance).toEqual({ p1: entry });
    expect(input.attendanceConfirmedAt).toBe('x');
  });
  it('withoutCourseFields drops courseKey and the attendance fields, keeps the rest, does not mutate', () => {
    const input = { ...base, courseKey: 'c1', attendance: { p1: entry }, attendanceConfirmedAt: 'x' };
    const out = withoutCourseFields(input);
    expect('courseKey' in out).toBe(false);
    for (const k of ATTENDANCE_FIELDS) expect(k in out).toBe(false);
    expect(out.name).toBe(base.name);
    expect(input.courseKey).toBe('c1');
    expect(input.attendance).toEqual({ p1: entry });
  });
  it('resetAttendance is an empty, unconfirmed record', () => {
    expect(resetAttendance()).toEqual({ attendance: {}, attendanceConfirmedAt: '' });
  });
  it('a spread of a confirmed event with resetAttendance carries no confirmation', () => {
    const confirmed = { ...base, attendance: { p1: entry }, attendanceConfirmedBy: avatar, attendanceConfirmedAt: '20261101120000' };
    const copy = { ...confirmed, ...resetAttendance() };
    expect(copy.attendanceConfirmedBy).toBeUndefined();
    expect(copy.attendanceConfirmedAt).toBe('');
    expect(copy.attendance).toEqual({});
  });
  it('confirmedOccurrences keeps only confirmed events', () => {
    const a = { ...base, okey: 'a' };
    const b = { ...base, okey: 'b', attendanceConfirmedAt: 'x' };
    expect(confirmedOccurrences([a, b])).toEqual([b]);
  });
});

describe('nextInvitationState', () => {
  it('cycles pending -> accepted -> declined -> pending', () => {
    expect(nextInvitationState('pending')).toBe('accepted');
    expect(nextInvitationState('accepted')).toBe('declined');
    expect(nextInvitationState('declined')).toBe('pending');
  });
  it('treats the retired maybe of a legacy document like pending', () => {
    expect(nextInvitationState(LEGACY_MAYBE)).toBe('accepted');
  });
});

describe('bestScheduleColumn', () => {
  it('returns the index of the highest count', () => {
    expect(bestScheduleColumn([2, 5, 3])).toBe(1);
  });
  it('returns the first index on a tie', () => {
    expect(bestScheduleColumn([4, 4, 1])).toBe(0);
  });
  it('returns -1 when nobody accepted', () => {
    expect(bestScheduleColumn([0, 0, 0])).toBe(-1);
  });
  it('returns -1 for an empty poll', () => {
    expect(bestScheduleColumn([])).toBe(-1);
  });
});

describe('getCaleventGroupKey', () => {
  const calendars = [{ okey: 'club', owner: 'org.scs' }, { okey: 'crew', owner: 'group.g1' }, { okey: 'board', owner: 'group.g2' }];

  it('finds the group that owns a calendar of the event', () => {
    expect(getCaleventGroupKey(['club', 'crew'], calendars)).toBe('g1');
  });

  it('takes the first group calendar of the event', () => {
    expect(getCaleventGroupKey(['board', 'crew'], calendars)).toBe('g2');
  });

  it('is empty without a group calendar', () => {
    expect(getCaleventGroupKey(['club'], calendars)).toBe('');
    expect(getCaleventGroupKey(['unknown'], calendars)).toBe('');
    expect(getCaleventGroupKey(undefined, calendars)).toBe('');
  });
});

describe('buildSchedulePollLink', () => {
  it('builds the deep link into the group calendar', () => {
    expect(buildSchedulePollLink('https://scs.app', 'cal1', 'abc'))
      .toBe('https://scs.app/calevent/cal1/c-calevents?poll=abc');
  });
  it('drops a trailing slash on the origin', () => {
    expect(buildSchedulePollLink('https://scs.app/', 'cal1', 'abc'))
      .toBe('https://scs.app/calevent/cal1/c-calevents?poll=abc');
  });
});

describe('buildCalEventLink', () => {
  it('deep-links through the list route, not through a /calevent/<okey> detail route', () => {
    // An okey would bind as :listId and render an EMPTY list — the reason the alias target
    // is a url and not a model target.
    expect(buildCalEventLink('https://scs.app', 'abc'))
      .toBe('https://scs.app/calevent/my/c-calevents?event=abc');
  });
  it('drops a trailing slash on the origin', () => {
    expect(buildCalEventLink('https://scs.app/', 'abc'))
      .toBe('https://scs.app/calevent/my/c-calevents?event=abc');
  });
  it('uses `my`, not the unfiltered `all` view the recipient lands in after closing the modal', () => {
    expect(buildCalEventLink('https://scs.app', 'abc')).toContain('/calevent/my/');
  });
});

describe('formatSchedulePollInviteMessage', () => {
  it('names the poll and carries the link', () => {
    const msg = formatSchedulePollInviteMessage('SCS Achter', 'https://scs.app/x');
    expect(msg).toContain('SCS Achter');
    expect(msg).toContain('https://scs.app/x');
  });
});

describe('formatDurationLabel', () => {
  it('formats hours and minutes', () => {
    expect(formatDurationLabel(90)).toBe('1 h 30 min');
  });

  it('omits the minutes on a full hour', () => {
    expect(formatDurationLabel(120)).toBe('2 h');
  });

  it('omits the hours below one hour', () => {
    expect(formatDurationLabel(45)).toBe('45 min');
  });

  it('returns an empty label for a missing, zero or negative duration', () => {
    expect(formatDurationLabel(undefined)).toBe('');
    expect(formatDurationLabel(null)).toBe('');
    expect(formatDurationLabel(0)).toBe('');
    expect(formatDurationLabel(-30)).toBe('');
  });
});

describe('splitAttendees / isCaleventFull', () => {
  const person = (key: string): AvatarInfo =>
    ({ key, name1: key, name2: '', modelType: 'person', type: '', subType: '', label: '' });
  const att = (key: string, state: Attendee['state'] = 'accepted'): Attendee => ({ person: person(key), state });
  const names = (attendees: Attendee[]): string[] => attendees.map(a => a.person.key);
  const event = (attendees: Attendee[], maxAttendees: number): CalEventModel =>
    ({ ...new CalEventModel('t1'), attendees, maxAttendees });

  it('confirms everybody when the cap is 0 (unrestricted)', () => {
    const split = splitAttendees([att('a'), att('b'), att('c')], 0);
    expect(names(split.confirmed)).toEqual(['a', 'b', 'c']);
    expect(split.waiting).toEqual([]);
  });

  it('puts the sign-ups past the cap on the waiting list, in sign-up order', () => {
    const split = splitAttendees([att('a'), att('b'), att('c'), att('d')], 2);
    expect(names(split.confirmed)).toEqual(['a', 'b']);
    expect(names(split.waiting)).toEqual(['c', 'd']);
  });

  it('leaves the waiting list empty when the cap exceeds the list', () => {
    const split = splitAttendees([att('a')], 5);
    expect(names(split.confirmed)).toEqual(['a']);
    expect(split.waiting).toEqual([]);
  });

  it('does not let a declined or merely invited person occupy a slot', () => {
    const split = splitAttendees([att('a'), att('b', 'declined'), att('c'), att('d', 'invited')], 2);
    expect(names(split.confirmed)).toEqual(['a', 'c']);
    expect(split.waiting).toEqual([]);
    expect(names(split.others)).toEqual(['b', 'd']);
  });

  it('promotes the next in line once a confirmed attendee unsubscribes', () => {
    const before = [att('a'), att('b'), att('c')];
    expect(names(splitAttendees(before, 2).waiting)).toEqual(['c']);
    const after = [att('a'), att('b', 'declined'), att('c')];
    expect(names(splitAttendees(after, 2).confirmed)).toEqual(['a', 'c']);
    expect(splitAttendees(after, 2).waiting).toEqual([]);
  });

  it('treats a legacy document without attendees or maxAttendees as unrestricted and empty', () => {
    expect(splitAttendees(undefined, undefined)).toEqual({ confirmed: [], waiting: [], others: [] });
  });

  it('is full exactly when the accepted count reaches the cap', () => {
    expect(isCaleventFull(event([att('a')], 2))).toBe(false);
    expect(isCaleventFull(event([att('a'), att('b')], 2))).toBe(true);
    expect(isCaleventFull(event([att('a'), att('b'), att('c')], 2))).toBe(true);
  });

  it('is never full without a cap', () => {
    expect(isCaleventFull(event([att('a'), att('b')], 0))).toBe(false);
  });

  it('is not full when a declined attendee freed the slot', () => {
    expect(isCaleventFull(event([att('a'), att('b', 'declined')], 2))).toBe(false);
  });
});

describe('addInvitedAttendee', () => {
  const person = (key: string): AvatarInfo =>
    ({ key, name1: key, name2: '', modelType: 'person', type: '', subType: '', label: '' });

  it('adds a newly invited person as unanswered', () => {
    expect(addInvitedAttendee([], person('p1'))).toEqual([{ person: person('p1'), state: 'invited' }]);
  });

  it('never overwrites an answer that is already there', () => {
    const existing: Attendee[] = [{ person: person('p1'), state: 'accepted' }];
    expect(addInvitedAttendee(existing, person('p1'))).toEqual(existing);
  });

  it('keeps a declined answer too — re-inviting does not reset it', () => {
    const existing: Attendee[] = [{ person: person('p1'), state: 'declined' }];
    expect(addInvitedAttendee(existing, person('p1'))).toEqual(existing);
  });

  it('appends after the people already in the list', () => {
    const existing: Attendee[] = [{ person: person('p1'), state: 'accepted' }];
    expect(addInvitedAttendee(existing, person('p2')).map(a => a.person.key)).toEqual(['p1', 'p2']);
  });

  it('copes with a legacy document that has no attendees at all', () => {
    expect(addInvitedAttendee(undefined, person('p1'))).toEqual([{ person: person('p1'), state: 'invited' }]);
  });

  it('does not mutate the array it was given', () => {
    const existing: Attendee[] = [{ person: person('p1'), state: 'accepted' }];
    addInvitedAttendee(existing, person('p2'));
    expect(existing).toHaveLength(1);
  });

  it('removes the unanswered entry again when the invitation is withdrawn', () => {
    const existing: Attendee[] = [{ person: person('p1'), state: 'invited' }];
    expect(removeInvitedAttendee(existing, 'p1')).toEqual([]);
  });

  it('leaves an answer the person gave themselves — deleting the ask is not deleting the answer', () => {
    const accepted: Attendee[] = [{ person: person('p1'), state: 'accepted' }];
    const declined: Attendee[] = [{ person: person('p1'), state: 'declined' }];
    expect(removeInvitedAttendee(accepted, 'p1')).toEqual(accepted);
    expect(removeInvitedAttendee(declined, 'p1')).toEqual(declined);
  });

  it('touches nobody else and keeps the order', () => {
    const existing: Attendee[] = [
      { person: person('p1'), state: 'accepted' },
      { person: person('p2'), state: 'invited' },
      { person: person('p3'), state: 'invited' },
    ];
    expect(removeInvitedAttendee(existing, 'p2').map(a => a.person.key)).toEqual(['p1', 'p3']);
  });

  it('copes with a legacy document and with an empty key', () => {
    expect(removeInvitedAttendee(undefined, 'p1')).toEqual([]);
    const existing: Attendee[] = [{ person: person('p1'), state: 'invited' }];
    expect(removeInvitedAttendee(existing, '')).toEqual(existing);
  });

  it('does not mutate the array it was given', () => {
    const existing: Attendee[] = [{ person: person('p1'), state: 'invited' }];
    removeInvitedAttendee(existing, 'p1');
    expect(existing).toHaveLength(1);
  });
});

/**
 * Regression (2026-09-19): Udo Heinss held an accepted invitation to «Masters Achter» on the
 * group calendar `machter`, was not a member of that group, and therefore never saw the event
 * under 'Meine Termine' — the store consulted the invitation only for personal events.
 */
describe('isCaleventInView', () => {
  const groupEvent = (): CalEventModel =>
    ({ okey: 'e1', calendars: ['machter'], responsiblePersons: [] }) as unknown as CalEventModel;
  const personalEvent = (): CalEventModel =>
    ({ okey: 'e2', calendars: [], responsiblePersons: [] }) as unknown as CalEventModel;
  const ctx = (over: Partial<{ myCalendarKeys: string[]; personKey: string; isInvited: boolean }> = {}) =>
    ({ myCalendarKeys: [], personKey: 'udo', isInvited: false, ...over });

  it("shows an invited non-member the group event under 'my'", () => {
    expect(isCaleventInView(groupEvent(), 'my', ctx({ isInvited: true }))).toBe(true);
  });

  it("hides a group event under 'my' from a non-member without an invitation", () => {
    expect(isCaleventInView(groupEvent(), 'my', ctx())).toBe(false);
  });

  it("shows a group event under 'my' to a member of the owning group", () => {
    expect(isCaleventInView(groupEvent(), 'my', ctx({ myCalendarKeys: ['machter'] }))).toBe(true);
  });

  it("shows every event under 'all' and none under 'personal'", () => {
    expect(isCaleventInView(groupEvent(), 'all', ctx())).toBe(true);
    expect(isCaleventInView(groupEvent(), 'personal', ctx({ isInvited: true }))).toBe(false);
  });

  it('matches an explicit calendar okey on the calendars array alone', () => {
    expect(isCaleventInView(groupEvent(), 'machter', ctx())).toBe(true);
    expect(isCaleventInView(groupEvent(), 'scs', ctx({ isInvited: true }))).toBe(false);
  });

  it("shows a group event under 'my' to a non-member on the attendee list (spec §5.7)", () => {
    const attended = { ...groupEvent(), attendees: [{ person: { key: 'udo' }, state: 'accepted' }] } as unknown as CalEventModel;
    expect(isCaleventInView(attended, 'my', ctx())).toBe(true);
    expect(isCaleventInView(attended, 'my', ctx({ personKey: 'anna' }))).toBe(false);
    expect(isCaleventInView(attended, 'my', ctx({ personKey: '' }))).toBe(false);
  });

  it('keeps a personal event to its organiser and its invitees', () => {
    const organiser = { okey: 'e2', calendars: [], responsiblePersons: [{ key: 'udo' }] } as unknown as CalEventModel;
    expect(isCaleventInView(organiser, 'my', ctx())).toBe(true);
    expect(isCaleventInView(personalEvent(), 'my', ctx({ isInvited: true }))).toBe(true);
    expect(isCaleventInView(personalEvent(), 'my', ctx())).toBe(false);
    expect(isCaleventInView(personalEvent(), 'machter', ctx({ isInvited: true }))).toBe(false);
  });
});

describe('getPublicCaleventIndex', () => {
  const event = Object.assign(new CalEventModel('scs'), {
    name: 'Training U14', startDate: '20261105', locations: [{ key: 'l1', name1: 'Halle', name2: '', label: 'Halle', modelType: 'location', type: '', subType: '' } as AvatarInfo], calendars: ['public', 'kids'],
    responsiblePersons: [{ key: 'pT', name1: 'Tina', name2: 'Trainerli' } as AvatarInfo],
  });

  it('has the date, name, location and calendars of the full index', () => {
    expect(getPublicCaleventIndex(event)).toBe('d:20261105 n:Training U14 l:Halle c:public,kids');
  });

  it('never contains a responsible person, unlike the full index', () => {
    expect(getCaleventIndex(event)).toContain('Trainerli');
    expect(getPublicCaleventIndex(event)).not.toContain('Trainerli');
    expect(getPublicCaleventIndex(event)).not.toContain('p:');
  });
});

describe('newCalEvent', () => {
  const types = (...names: string[]) => ({ items: names.map(n => new CategoryItemModel(n, '')) }) as CategoryListModel;

  it('keeps the default type when the tenant offers it', () => {
    expect(newCalEvent('t', types('meeting', 'training')).type).toBe('training');
  });

  it('starts with the first offered type when the default is not offered', () => {
    expect(newCalEvent('t', types('meeting', 'party')).type).toBe('meeting');
  });

  it('keeps the default type while the list is not loaded', () => {
    expect(newCalEvent('t', undefined).type).toBe('training');
    expect(newCalEvent('t', types()).type).toBe('training');
  });
});

describe('applyAttendanceFor (Vollmacht, spec 1.180 §5.2)', () => {
  const person = (key: string): AvatarInfo =>
    ({ key, name1: key, name2: '', modelType: 'person', type: '', subType: '', label: '' });
  const att = (key: string, state: Attendee['state'] = 'accepted', actedByKey?: string): Attendee =>
    actedByKey ? { person: person(key), state, actedByKey } : { person: person(key), state };
  const keys = (attendees: Attendee[]): string[] => attendees.map(a => a.person.key);

  it('adds a new attendee at the end', () => {
    const result = applyAttendanceFor([att('a')], person('anna'), 'accepted', 'beat', 0);
    expect(keys(result.attendees)).toEqual(['a', 'anna']);
    expect(result.attendees[1].state).toBe('accepted');
  });

  it('moves a grantor who accepts from a non-accepted state to the end', () => {
    const result = applyAttendanceFor([att('anna', 'declined'), att('a'), att('b')], person('anna'), 'accepted', 'beat', 0);
    expect(keys(result.attendees)).toEqual(['a', 'b', 'anna']);
    expect(result.attendees[2].state).toBe('accepted');
  });

  it('declines in place', () => {
    const result = applyAttendanceFor([att('anna'), att('a')], person('anna'), 'declined', 'beat', 0);
    expect(keys(result.attendees)).toEqual(['anna', 'a']);
    expect(result.attendees[0].state).toBe('declined');
  });

  it('reports the waiting list when the event was full before the sign-up', () => {
    const result = applyAttendanceFor([att('a'), att('b')], person('anna'), 'accepted', 'beat', 2);
    expect(result.isFull).toBe(true);
    expect(result.waitlisted).toBe(true);
  });

  it('does not report the waiting list on an event with a free seat, nor for somebody already accepted', () => {
    expect(applyAttendanceFor([att('a')], person('anna'), 'accepted', 'beat', 2).waitlisted).toBe(false);
    const already = applyAttendanceFor([att('anna'), att('a')], person('anna'), 'accepted', 'beat', 2);
    expect(already.isFull).toBe(true);
    expect(already.waitlisted).toBe(false);
  });

  it('never reports the waiting list for a cancellation', () => {
    expect(applyAttendanceFor([att('a'), att('b')], person('anna'), 'declined', 'beat', 2).waitlisted).toBe(false);
  });

  it('stamps actedByKey when a delegate answers', () => {
    const result = applyAttendanceFor([], person('anna'), 'accepted', 'beat', 0);
    expect(result.attendees[0].actedByKey).toBe('beat');
  });

  it('clears actedByKey when the subject answers themself', () => {
    const result = applyAttendanceFor([att('anna', 'accepted', 'beat')], person('anna'), 'declined', 'anna', 0);
    expect(result.attendees[0]).toEqual({ person: person('anna'), state: 'declined' });
    expect('actedByKey' in result.attendees[0]).toBe(false);
  });

  it('keeps the stored person of an existing entry and leaves everybody else untouched', () => {
    const stored = { ...att('anna', 'declined'), person: { ...person('anna'), name1: 'Anna' } };
    const other = att('a');
    const result = applyAttendanceFor([stored, other], person('anna'), 'accepted', 'beat', 0);
    expect(result.attendees[0]).toBe(other);
    expect(result.attendees[1].person.name1).toBe('Anna');
  });

  it('does not mutate its input', () => {
    const input = [att('anna', 'declined')];
    applyAttendanceFor(input, person('anna'), 'accepted', 'beat', 0);
    expect(input).toEqual([att('anna', 'declined')]);
  });

  it('treats an undefined list as empty', () => {
    expect(keys(applyAttendanceFor(undefined, person('anna'), 'accepted', 'anna', 0).attendees)).toEqual(['anna']);
  });
});

describe('stampActedBy', () => {
  const person = (key: string): AvatarInfo =>
    ({ key, name1: key, name2: '', modelType: 'person', type: '', subType: '', label: '' });

  it('stamps only the subject entry for a delegate', () => {
    const other: Attendee = { person: person('a'), state: 'accepted' };
    const result = stampActedBy([other, { person: person('anna'), state: 'invited' }], 'anna', 'beat');
    expect(result[0]).toBe(other);
    expect(result[1].actedByKey).toBe('beat');
  });

  it('removes the stamp for a self answer and returns the same list when there is nothing to remove', () => {
    const stamped = stampActedBy([{ person: person('anna'), state: 'accepted', actedByKey: 'beat' }], 'anna', 'anna');
    expect('actedByKey' in stamped[0]).toBe(false);
    const plain: Attendee[] = [{ person: person('anna'), state: 'accepted' }];
    expect(stampActedBy(plain, 'anna', undefined)).toBe(plain);
  });
});

describe('grantorAttendOptions', () => {
  const groupEvent = (over: Partial<CalEventModel> = {}): CalEventModel =>
    ({ ...new CalEventModel('t1'), okey: 'e1', startDate: '20990101', calendars: ['group-cal'], ...over });
  const grantor = (key: string, over: Partial<{ hasInvitation: boolean; mayJoinOpen: boolean }> = {}) =>
    ({ key, name: key.toUpperCase(), hasInvitation: false, mayJoinOpen: true, ...over });

  it('leaves out a grantor outside the group without an invitation', () => {
    expect(grantorAttendOptions(groupEvent(), [grantor('anna', { mayJoinOpen: false })])).toEqual([]);
  });

  it('includes a grantor who holds an invitation', () => {
    expect(grantorAttendOptions(groupEvent(), [grantor('anna', { mayJoinOpen: false, hasInvitation: true })]))
      .toEqual([{ key: 'anna', name: 'ANNA', state: 'invited' }]);
  });

  it('includes a group member with the current attendance state', () => {
    const event = groupEvent({ attendees: [{ person: { key: 'anna', name1: 'Anna', name2: '', modelType: 'person', type: '', subType: '', label: '' }, state: 'accepted' }] });
    expect(grantorAttendOptions(event, [grantor('anna'), grantor('max', { mayJoinOpen: false })]))
      .toEqual([{ key: 'anna', name: 'ANNA', state: 'accepted' }]);
  });

  it('offers a personal event only to a grantor who is invited or already on the list', () => {
    const personal = groupEvent({ calendars: [] });
    expect(grantorAttendOptions(personal, [grantor('anna')])).toEqual([]);
    expect(grantorAttendOptions(personal, [grantor('anna', { hasInvitation: true })]))
      .toEqual([{ key: 'anna', name: 'ANNA', state: 'invited' }]);
    const listed = groupEvent({ calendars: [], attendees: [{ person: { key: 'anna', name1: 'Anna', name2: '', modelType: 'person', type: '', subType: '', label: '' }, state: 'declined' }] });
    expect(grantorAttendOptions(listed, [grantor('anna')])).toEqual([{ key: 'anna', name: 'ANNA', state: 'declined' }]);
  });

  it('offers nothing on a closed event', () => {
    expect(grantorAttendOptions(groupEvent({ state: 'cancelled' }), [grantor('anna', { hasInvitation: true })])).toEqual([]);
  });
});

describe('groupAttendeesForEmail', () => {
  const att = (key: string, state: Attendee['state'], modelType: AvatarInfo['modelType'] = 'person'): Attendee =>
    ({ person: { key, name1: '', name2: '', modelType, type: '', subType: '', label: '' }, state });
  const keys = (g: ReturnType<typeof groupAttendeesForEmail>) =>
    ({ confirmed: g.confirmed.map(p => p.key), waiting: g.waiting.map(p => p.key), invited: g.invited.map(p => p.key), declined: g.declined.map(p => p.key) });

  it('splits an uncapped event into participants, undecided and declined', () => {
    const attendees = [att('a', 'accepted'), att('b', 'invited'), att('c', 'declined'), att('d', 'accepted')];
    expect(keys(groupAttendeesForEmail({ attendees, maxAttendees: 0 })))
      .toEqual({ confirmed: ['a', 'd'], waiting: [], invited: ['b'], declined: ['c'] });
  });

  it('puts the accepted beyond the cap on the waiting list', () => {
    const attendees = [att('a', 'accepted'), att('b', 'accepted'), att('c', 'accepted')];
    expect(keys(groupAttendeesForEmail({ attendees, maxAttendees: 2 })))
      .toEqual({ confirmed: ['a', 'b'], waiting: ['c'], invited: [], declined: [] });
  });

  it('leaves out non-person attendees and duplicates', () => {
    const attendees = [att('a', 'accepted'), att('o', 'accepted', 'org'), att('a', 'accepted')];
    expect(keys(groupAttendeesForEmail({ attendees, maxAttendees: undefined })).confirmed).toEqual(['a']);
  });

  it('copes with a legacy document without attendees', () => {
    expect(keys(groupAttendeesForEmail({ attendees: undefined as unknown as Attendee[], maxAttendees: 0 })))
      .toEqual({ confirmed: [], waiting: [], invited: [], declined: [] });
  });
});

describe('getWrittenCountLabel', () => {
  it('names only the total when every occurrence was written', () => {
    expect(getWrittenCountLabel(12, 12)).toBe('12');
  });

  it('names both numbers when some occurrences could not be stored', () => {
    expect(getWrittenCountLabel(9, 12)).toBe('9 von 12');
  });
});
