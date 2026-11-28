import { describe, expect, it } from 'vitest';
import { zurichStoreDateTime } from './date.util';
import { getOnlineMeetingPhase, getOnlineMeetingWindow } from './online-meeting.util';

describe('getOnlineMeetingWindow', () => {
  it('opens 15 min before the start and closes 30 min after the end', () => {
    expect(getOnlineMeetingWindow({ startDate: '20261210', startTime: '1900', durationMinutes: 120, fullDay: false })).toEqual({
      opensAt: '20261210184500',
      closesAt: '20261210213000',
    });
  });

  it('window crosses midnight', () => {
    expect(getOnlineMeetingWindow({ startDate: '20261210', startTime: '2330', durationMinutes: 90, fullDay: false })?.closesAt).toBe('20261211013000');
  });

  it('full-day event has no window', () => {
    expect(getOnlineMeetingWindow({ startDate: '20261210', startTime: '1900', durationMinutes: 60, fullDay: true })).toBeUndefined();
    expect(getOnlineMeetingWindow({ startDate: '20261210', startTime: '', durationMinutes: 60, fullDay: false })).toBeUndefined();
    expect(getOnlineMeetingWindow({ startDate: '20261210', startTime: 'abc', durationMinutes: 60, fullDay: false })).toBeUndefined();
  });
});

describe('getOnlineMeetingPhase', () => {
  const w = { opensAt: '20261210184500', closesAt: '20261210213000' };
  it('classifies now against the window', () => {
    expect(getOnlineMeetingPhase(w, '20261210184459')).toBe('before');
    expect(getOnlineMeetingPhase(w, '20261210184500')).toBe('open');
    expect(getOnlineMeetingPhase(w, '20261210213000')).toBe('open');
    expect(getOnlineMeetingPhase(w, '20261210213001')).toBe('over');
  });
});

describe('zurichStoreDateTime', () => {
  it('returns the Zurich wall clock', () => {
    expect(zurichStoreDateTime(new Date('2026-07-01T10:00:00Z'))).toBe('20260701120000');
    expect(zurichStoreDateTime(new Date('2026-12-01T10:00:00Z'))).toBe('20261201110000');
  });
});
