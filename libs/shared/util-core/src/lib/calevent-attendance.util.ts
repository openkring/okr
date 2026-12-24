import { CalEventModel } from '@okr/shared-models';

import { isExternalCalevent } from './calendar.util';
import { addDuration, DateFormat, getDayDiff, getTodayStr, isPastDate } from './date.util';

/**
 * Whether An-/Abmeldung is closed on this event, regardless of who asks: it is over (its last day,
 * `getCaleventLastDay`, lies before today), locked by the organiser, or called off
 * (state 'cancelled'), or imported from an external calendar (`externalUid` set, spec 1.240: read-only).
 *
 * Lives here (not in `@okr/calendar-calevent-util`) so that the invitation rule in `invitation.util.ts` —
 * used by the app badge and the dashboard invitations card — can share it.
 * `isAttendanceClosed` in `@okr/calendar-calevent-util` delegates to it; the push gate in
 * `apps/functions/src/calendar/invitation.ts` (`shouldNotifyInvitation`) mirrors it.
 *
 * Firestore reads skip model defaults: `isLocked`/`state` may be undefined on legacy docs, which
 * reads as "not locked" / "not cancelled".
 *
 * `today` (StoreDate) defaults to the local clock; the Cloud Functions pass their Europe/Zurich day.
 */
export function isCaleventAttendanceClosed(
  event: Pick<CalEventModel, 'startDate' | 'endDate' | 'isLocked' | 'state'> & { externalUid?: string },
  today: string = getTodayStr(DateFormat.StoreDate),
): boolean {
  return isPastDate(getCaleventLastDay(event), DateFormat.StoreDate, today) || !!event.isLocked || event.state === 'cancelled'
    || isExternalCalevent(event);
}

/**
 * The last day of an event: `endDate` when it lies after `startDate` (a multi-day event), else `startDate`.
 *
 * An `endDate` before the start is ignored: series created before 1.194 copied the first occurrence's
 * `endDate` onto every occurrence, so all but the first ended before they began — they read as past
 * (no An-/Abmelden, no «Serie anzeigen») and FullCalendar fell back to a one-hour slot.
 */
export function getCaleventLastDay(event: Pick<CalEventModel, 'startDate' | 'endDate'>): string {
  const end = event.endDate ?? '';
  return /^\d{8}$/.test(end) && end > event.startDate ? end : event.startDate;
}

/**
 * The `endDate` an event gets when it is moved (or copied as a series occurrence) to `newStartDate`:
 * the same number of days after the new start as before. A single-day event ends on its new start.
 */
export function shiftCaleventEndDate(event: Pick<CalEventModel, 'startDate' | 'endDate'>, newStartDate: string): string {
  const span = getDayDiff(event.startDate, getCaleventLastDay(event));
  return span > 0 ? addDuration(newStartDate, { days: span }) : newStartDate;
}
