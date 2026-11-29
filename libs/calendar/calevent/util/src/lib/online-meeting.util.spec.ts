import { describe, expect, it } from 'vitest';

import { CALEVENT_I18N_KEYS } from './calevent-i18n';
import { buildOnlineMeetingUrl, formatOnlineMeetingOpensAt, getOfferedOnlineMeetingWindow, getOnlineMeetingButtonState, getOnlineMeetingRefusalKey, OnlineMeetingEvent } from './online-meeting.util';

const ev: OnlineMeetingEvent = { isOnlineMeeting: true, state: 'definitive', startDate: '20261205', startTime: '19:00', durationMinutes: 90, fullDay: false };

describe('getOfferedOnlineMeetingWindow', () => {
  it('offers the window of an online event before and during the meeting', () => {
    expect(getOfferedOnlineMeetingWindow(ev, true, '20261201120000')).toEqual({ opensAt: '20261205184500', closesAt: '20261205210000' });
    expect(getOfferedOnlineMeetingWindow(ev, true, '20261205200000')).toBeDefined();
  });

  it('hides it once the window is over', () => {
    expect(getOfferedOnlineMeetingWindow(ev, true, '20261205210100')).toBeUndefined();
  });

  it('hides it without the integration, for a plain or legacy event, a cancelled or full-day event', () => {
    const now = '20261201120000';
    expect(getOfferedOnlineMeetingWindow(ev, false, now)).toBeUndefined();
    expect(getOfferedOnlineMeetingWindow({ ...ev, isOnlineMeeting: false }, true, now)).toBeUndefined();
    expect(getOfferedOnlineMeetingWindow({ ...ev, isOnlineMeeting: undefined }, true, now)).toBeUndefined();
    expect(getOfferedOnlineMeetingWindow({ ...ev, state: 'cancelled' }, true, now)).toBeUndefined();
    expect(getOfferedOnlineMeetingWindow({ ...ev, fullDay: true }, true, now)).toBeUndefined();
    expect(getOfferedOnlineMeetingWindow(undefined, true, now)).toBeUndefined();
  });
});

describe('formatOnlineMeetingOpensAt / getOnlineMeetingButtonState', () => {
  it('shows only the time on the same day, else date and time', () => {
    expect(formatOnlineMeetingOpensAt('20261205184500', '20261205100000')).toEqual({ time: '18:45' });
    expect(formatOnlineMeetingOpensAt('20261205184500', '20261204230000')).toEqual({ date: '05.12.2026', time: '18:45' });
  });

  it('maps the phase', () => {
    const window = { opensAt: '20261205184500', closesAt: '20261205210000' };
    expect(getOnlineMeetingButtonState(window, '20261205184459')).toEqual({ phase: 'before', opensAt: { time: '18:45' } });
    expect(getOnlineMeetingButtonState(window, '20261205184500').phase).toBe('open');
  });
});

describe('buildOnlineMeetingUrl', () => {
  it('puts the pass into the query and encodes both parts', () => {
    expect(buildOnlineMeetingUrl('meet.kring.ch', 'scs-ab12', 'a.b.c')).toBe('https://meet.kring.ch/scs-ab12?jwt=a.b.c');
    expect(buildOnlineMeetingUrl('meet.kring.ch', 'a b', 'x+y')).toBe('https://meet.kring.ch/a%20b?jwt=x%2By');
  });
});

describe('getOnlineMeetingRefusalKey', () => {
  it('maps every refusal to a toast text', () => {
    expect(getOnlineMeetingRefusalKey('too-early')).toBe(CALEVENT_I18N_KEYS.online_refused_too_early);
    expect(getOnlineMeetingRefusalKey('over')).toBe(CALEVENT_I18N_KEYS.online_refused_over);
    expect(getOnlineMeetingRefusalKey('cancelled')).toBe(CALEVENT_I18N_KEYS.online_refused_cancelled);
    expect(getOnlineMeetingRefusalKey('not-member')).toBe(CALEVENT_I18N_KEYS.online_refused_not_member);
    for (const r of ['not-online', 'not-enabled', 'not-found'] as const) {
      expect(getOnlineMeetingRefusalKey(r)).toBe(CALEVENT_I18N_KEYS.online_refused_not_online);
    }
  });
});
