import { convertDateFormatToString, DateFormat, getOnlineMeetingPhase, getOnlineMeetingWindow, OnlineMeetingPhase, OnlineMeetingRefusal, OnlineMeetingWindow } from '@okr/shared-util-core';

import { CALEVENT_I18N_KEYS } from './calevent-i18n';

/** What the client needs of an event to decide whether to offer «Online teilnehmen» (spec 1.184 §7). */
export type OnlineMeetingEvent = {
  isOnlineMeeting?: boolean;
  state?: string;
  startDate: string;
  startTime: string;
  durationMinutes: number;
  fullDay: boolean;
};

/**
 * The join window of an event while the join action is offered: the event is an online meeting, the
 * tenant enabled the integration and the window is not over yet. Undefined hides the button and the
 * ActionSheet entry. The client only hides what cannot work; the callable is the real gate.
 * A legacy event has no `isOnlineMeeting` field, so it is read with `?? false`.
 * @param now StoreDateTime `yyyyMMddHHmmss` of the device clock
 */
export function getOfferedOnlineMeetingWindow(ev: OnlineMeetingEvent | undefined, integrationOn: boolean, now: string): OnlineMeetingWindow | undefined {
  if (!ev || !integrationOn || !(ev.isOnlineMeeting ?? false) || ev.state === 'cancelled') return undefined;
  const window = getOnlineMeetingWindow(ev);
  if (!window || getOnlineMeetingPhase(window, now) === 'over') return undefined;
  return window;
}

export type OnlineMeetingOpensAt = { time: string; date?: string };

/**
 * When the join window opens, for «Öffnet um {time}» / «Öffnet am {date} um {time}»: `date` is only set when
 * the window opens on another day than `now` ('05.12.2026'), so the caller picks the matching key.
 * @param opensAt StoreDateTime of the window start
 * @param now StoreDateTime of the device clock
 */
export function formatOnlineMeetingOpensAt(opensAt: string, now: string): OnlineMeetingOpensAt {
  const time = convertDateFormatToString(opensAt, DateFormat.StoreDateTime, DateFormat.Time, false);
  if (opensAt.substring(0, 8) === now.substring(0, 8)) return { time };
  const date = convertDateFormatToString(opensAt.substring(0, 8), DateFormat.StoreDate, DateFormat.ViewDate, false);
  return { date, time };
}

export type OnlineMeetingButtonState = { phase: OnlineMeetingPhase; opensAt: OnlineMeetingOpensAt };

/** Phase and opening time of the join button. */
export function getOnlineMeetingButtonState(window: OnlineMeetingWindow, now: string): OnlineMeetingButtonState {
  return { phase: getOnlineMeetingPhase(window, now), opensAt: formatOnlineMeetingOpensAt(window.opensAt, now) };
}

/**
 * The new-tab fallback URL `https://<domain>/<room>?jwt=<pass>` (spec 1.184 §7). The pass is visible in
 * the address bar; it works for this one room only and expires with the join window.
 */
export function buildOnlineMeetingUrl(domain: string, roomName: string, jwt: string): string {
  return `https://${domain}/${encodeURIComponent(roomName)}?jwt=${encodeURIComponent(jwt)}`;
}

/** The i18n key of the toast that explains a refusal of the callable. */
export function getOnlineMeetingRefusalKey(reason: OnlineMeetingRefusal, withDate = false): string {
  switch (reason) {
    case 'too-early':  return withDate ? CALEVENT_I18N_KEYS.online_refused_too_early_date : CALEVENT_I18N_KEYS.online_refused_too_early;
    case 'over':       return CALEVENT_I18N_KEYS.online_refused_over;
    case 'cancelled':  return CALEVENT_I18N_KEYS.online_refused_cancelled;
    case 'not-member': return CALEVENT_I18N_KEYS.online_refused_not_member;
    default:           return CALEVENT_I18N_KEYS.online_refused_not_online;   // not-online, not-enabled, not-found
  }
}
