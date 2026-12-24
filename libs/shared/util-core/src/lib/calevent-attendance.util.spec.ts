import { describe, expect, it } from 'vitest';

import { CalEventModel } from '@okr/shared-models';

import { getCaleventLastDay, isCaleventAttendanceClosed, shiftCaleventEndDate } from './calevent-attendance.util';
import { DateFormat, getTodayStr } from './date.util';

const TODAY = getTodayStr(DateFormat.StoreDate);
const PAST = '20200101';
const FUTURE = '29991231';

function event(overrides: Partial<CalEventModel> = {}): CalEventModel {
  return Object.assign(new CalEventModel('scs'), { startDate: FUTURE, endDate: '' }, overrides);
}

describe('isCaleventAttendanceClosed', () => {
  it('is open for a future, unlocked, definitive event', () => {
    expect(isCaleventAttendanceClosed(event())).toBe(false);
  });

  it('is open for an event happening today', () => {
    expect(isCaleventAttendanceClosed(event({ startDate: TODAY }))).toBe(false);
  });

  it('is open for a multi-day event that started in the past and ends in the future', () => {
    expect(isCaleventAttendanceClosed(event({ startDate: PAST, endDate: FUTURE }))).toBe(false);
  });

  it('is closed for a past event', () => {
    expect(isCaleventAttendanceClosed(event({ startDate: PAST }))).toBe(true);
  });

  it('is closed when the endDate is past', () => {
    expect(isCaleventAttendanceClosed(event({ startDate: PAST, endDate: '20200102' }))).toBe(true);
  });

  it('is closed for a locked event', () => {
    expect(isCaleventAttendanceClosed(event({ isLocked: true }))).toBe(true);
  });

  it('is closed for a cancelled event', () => {
    expect(isCaleventAttendanceClosed(event({ state: 'cancelled' }))).toBe(true);
  });

  it('is closed for an event imported from an external calendar (spec 1.240)', () => {
    expect(isCaleventAttendanceClosed(event({ externalUid: 'uid-1@example.org' }))).toBe(true);
  });

  it('is open when externalUid is empty or missing (legacy doc)', () => {
    expect(isCaleventAttendanceClosed(event({ externalUid: '' }))).toBe(false);
    expect(isCaleventAttendanceClosed({ startDate: FUTURE, endDate: '', isLocked: false, state: 'definitive' })).toBe(false);
  });

  it('treats a legacy doc without isLocked/state as open', () => {
    const legacy = { startDate: FUTURE, endDate: '' } as unknown as CalEventModel;
    expect(isCaleventAttendanceClosed(legacy)).toBe(false);
  });
});

describe('isCaleventAttendanceClosed with an explicit today', () => {
  it('measures "over" against the given day', () => {
    expect(isCaleventAttendanceClosed(event({ startDate: '20261031' }), '20261101')).toBe(true);
    expect(isCaleventAttendanceClosed(event({ startDate: '20261031' }), '20261031')).toBe(false);
    expect(isCaleventAttendanceClosed(event({ startDate: '20261028', endDate: '20261101' }), '20261101')).toBe(false);
  });
});

describe('getCaleventLastDay', () => {
  it('is the start date when there is no end date', () => {
    expect(getCaleventLastDay({ startDate: '20261207', endDate: '' })).toBe('20261207');
  });
  it('is the end date of a multi-day event', () => {
    expect(getCaleventLastDay({ startDate: '20261207', endDate: '20261209' })).toBe('20261209');
  });
  it('ignores an end date before the start (a series occurrence that copied the first date)', () => {
    expect(getCaleventLastDay({ startDate: '20261207', endDate: '20261130' })).toBe('20261207');
  });
});

describe('isCaleventAttendanceClosed with a stale end date', () => {
  it('is open for a future occurrence whose endDate lies before its start', () => {
    expect(isCaleventAttendanceClosed(event({ startDate: FUTURE, endDate: PAST }))).toBe(false);
  });
});

describe('shiftCaleventEndDate', () => {
  it('moves a single-day end date along with the start', () => {
    expect(shiftCaleventEndDate({ startDate: '20261130', endDate: '20261130' }, '20261207')).toBe('20261207');
  });
  it('keeps the span of a multi-day event', () => {
    expect(shiftCaleventEndDate({ startDate: '20261130', endDate: '20261202' }, '20261207')).toBe('20261209');
  });
  it('treats a missing or stale end date as a single day', () => {
    expect(shiftCaleventEndDate({ startDate: '20261130', endDate: '' }, '20261207')).toBe('20261207');
    expect(shiftCaleventEndDate({ startDate: '20261214', endDate: '20261130' }, '20261221')).toBe('20261221');
  });
});
