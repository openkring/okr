import { CalEventModel, InvitationModel } from '@okr/shared-models';
import { addDuration, addTime, getCaleventLastDay, isCaleventAttendanceClosed, prettyFormatDate } from '@okr/shared-util-core';

/** An event the person has to do with, and their invitation to it when there is one. */
export interface DeclineItem {
  event: CalEventModel;
  invitation?: InvitationModel;
}

/** What happens to the person's events of the period, each group by start. An event can be in `organising` as well. */
export interface DeclinePlan {
  /** is declined */
  open: DeclineItem[];
  /** event or invitation locked: stays as it is */
  locked: DeclineItem[];
  /** the person is an organiser: a replacement is needed */
  organising: DeclineItem[];
}

/** An event that began earlier and lasts longer is missed (accepted limit, design §7). */
const LONGEST_EVENT_DAYS = 31;

/** How long an event without a duration takes, as in the calendar export. */
const DEFAULT_DURATION_MINUTES = 60;

/** The first `startDate` to ask for, so that multi-day events reaching into the period are found. */
export function declineQueryStart(from: string): string {
  return addDuration(from, { days: -LONGEST_EVENT_DAYS });
}

/**
 * Sorts the events of `from`..`to` (both inclusive) into what declining them would do. The person takes part when they
 * have accepted, have not answered yet or hold a pending invitation. Left out: events that are over, cancelled, archived
 * or imported, and the text columns of a poll, which are dated the day they were added.
 * `today` (StoreDate) and `now` (hh:mm) are the local wall clock.
 */
export function planDeclines(
  events: CalEventModel[], invitations: InvitationModel[], personKey: string, from: string, to: string, today: string, now: string,
): DeclinePlan {
  const plan: DeclinePlan = { open: [], locked: [], organising: [] };
  const key = personKey.toLowerCase();
  if (!key) return plan;
  const isPerson = (other: string | undefined) => other?.toLowerCase() === key;

  for (const event of [...events].sort((a, b) => sortKey(a).localeCompare(sortKey(b)))) {
    if (event.isArchived || event.columnLabel) continue;
    if (!(event.startDate <= to && getCaleventLastDay(event) >= from)) continue;
    // the lock is a group of its own, hence not part of «closed» here
    if (isCaleventAttendanceClosed({ ...event, isLocked: false }, today) || hasEndedToday(event, today, now)) continue;

    const own = invitations.filter((i) => i.caleventKey === event.okey && isPerson(i.inviteeKey));
    const invitation = own.find((i) => i.state === 'pending') ?? own[0];
    const item: DeclineItem = invitation ? { event, invitation } : { event };

    const answer = event.attendees?.find((a) => isPerson(a.person?.key))?.state;
    if (answer === 'accepted' || answer === 'invited' || invitation?.state === 'pending') {
      (event.isLocked || invitation?.isLocked ? plan.locked : plan.open).push(item);
    }
    if (event.responsiblePersons?.some((p) => isPerson(p?.key))) plan.organising.push(item);
  }
  return plan;
}

/** True when the attendee list says that this person has declined. */
export function hasDeclined(event: CalEventModel, personKey: string): boolean {
  const key = personKey.toLowerCase();
  return !!event.attendees?.some((a) => a.state === 'declined' && a.person?.key?.toLowerCase() === key);
}

/** The day of an event, or its first and last day. */
export function declineDateText(event: CalEventModel): string {
  const lastDay = getCaleventLastDay(event);
  const start = prettyFormatDate(event.startDate);
  return lastDay === event.startDate ? start : `${start} – ${prettyFormatDate(lastDay)}`;
}

/**
 * True when an event of today has ended by `now`. A full-day event and one of several days are over only after their last
 * day, and so is one without a readable start time.
 */
function hasEndedToday(event: CalEventModel, today: string, now: string): boolean {
  if (event.startDate !== today || getCaleventLastDay(event) !== today || event.fullDay) return false;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(event.startTime ?? '')) return false;
  const minutes = event.durationMinutes > 0 ? event.durationMinutes : DEFAULT_DURATION_MINUTES;
  const end = addTime(event.startTime, 0, minutes);
  // an end that is not after the start lies on the next day
  return end > event.startTime && end <= now;
}

function sortKey(event: CalEventModel): string {
  return `${event.startDate ?? ''}${event.startTime ?? ''}`;
}
