/**
 * Join window of an online meeting (spec 1.184). Pure wall-clock arithmetic on StoreDate/StoreTime
 * (local Zurich wall clock): no time zone and no DST math, results compare lexicographically.
 * Shared by the Cloud Function that mints the join token and the app that shows the join button.
 */

export const ONLINE_MEETING_OPENS_BEFORE_MIN = 15;
export const ONLINE_MEETING_CLOSES_AFTER_MIN = 30;

/** Both values are StoreDateTime `yyyyMMddHHmmss`. */
export type OnlineMeetingWindow = { opensAt: string; closesAt: string };

export type OnlineMeetingPhase = 'before' | 'open' | 'over';

export type OnlineMeetingRefusal = 'not-enabled' | 'not-found' | 'cancelled' | 'not-online' | 'too-early' | 'over' | 'not-member';

export type OnlineMeetingTokenResponse =
  | { ok: true; domain: string; roomName: string; jwt: string; expiresAt: string }
  | { ok: false; reason: OnlineMeetingRefusal; opensAt?: string };

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function shiftMinutes(startDate: string, hour: number, minute: number, deltaMin: number): string {
  const y = Number(startDate.slice(0, 4));
  const mo = Number(startDate.slice(4, 6));
  const d = Number(startDate.slice(6, 8));
  const t = new Date(Date.UTC(y, mo - 1, d, hour, minute + deltaMin, 0));
  return `${t.getUTCFullYear()}${pad(t.getUTCMonth() + 1)}${pad(t.getUTCDate())}${pad(t.getUTCHours())}${pad(t.getUTCMinutes())}00`;
}

/**
 * The join window of a timed event: opens 15 min before the start, closes 30 min after the end.
 * Full-day events and events without a valid start time have no window.
 */
export function getOnlineMeetingWindow(ev: { startDate: string; startTime: string; durationMinutes: number; fullDay: boolean }): OnlineMeetingWindow | undefined {
  if (ev.fullDay) return undefined;
  if (!/^\d{8}$/.test(ev.startDate)) return undefined;
  const m = /^(\d{2}):?(\d{2})$/.exec(ev.startTime ?? '');
  if (!m) return undefined;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour > 23 || minute > 59) return undefined;
  const duration = Number.isFinite(ev.durationMinutes) && ev.durationMinutes > 0 ? ev.durationMinutes : 0;
  return {
    opensAt: shiftMinutes(ev.startDate, hour, minute, -ONLINE_MEETING_OPENS_BEFORE_MIN),
    closesAt: shiftMinutes(ev.startDate, hour, minute, duration + ONLINE_MEETING_CLOSES_AFTER_MIN),
  };
}

/** `now` is a StoreDateTime in the same (Zurich wall clock) frame as the window. Both ends are inclusive. */
export function getOnlineMeetingPhase(window: OnlineMeetingWindow, now: string): OnlineMeetingPhase {
  if (now < window.opensAt) return 'before';
  if (now > window.closesAt) return 'over';
  return 'open';
}
