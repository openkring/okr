import { createHash } from 'node:crypto';

import { splitAttendees } from '@okr/calendar-calevent-util';
import { CalEventModel, CommentModel } from '@okr/shared-models';
import { addDuration, convertDateFormatToString, DateFormat, getCaleventLastDay, getEventLocationName } from '@okr/shared-util-core';

import { caleventDeepLink, shorten } from '../recipients';

const TIME_ZONE = 'Europe/Zurich';
const MAX_COMMENTS = 10;
const MAX_COMMENT_LENGTH = 200;

export interface GcalEvent {
  id: string;
  status: 'confirmed';
  summary: string;
  description: string;
  location: string;
  start: { date?: string; dateTime?: string; timeZone?: string };
  end: GcalEvent['start'];
  extendedProperties: { private: { kringKey: string } };
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** Google allows base32hex ids (0-9, a-v), so hex fits. The same calevent always gets the same id. */
export function googleEventId(caleventKey: string): string {
  return sha256(caleventKey).slice(0, 40);
}

export function contentHash(ev: GcalEvent): string {
  return sha256(JSON.stringify(ev));
}

/** StoreTime is `HH:mm` (legacy `H:mm`, `HHmm`) → `HHmm`, or '' when empty or unreadable. */
function compactTime(time: string | undefined): string {
  const match = /^([01]?\d|2[0-3]):?([0-5]\d)$/.exec(time ?? '');
  return match ? `${match[1].padStart(2, '0')}${match[2]}` : '';
}

/** Start and end as local wall-clock time; an all-day end is exclusive. */
function times(e: CalEventModel): Pick<GcalEvent, 'start' | 'end'> {
  const time = compactTime(e.startTime);
  if (e.fullDay || !time) {
    const isoDate = (storeDate: string) => convertDateFormatToString(storeDate, DateFormat.StoreDate, DateFormat.IsoDate);
    const lastDay = e.fullDay ? getCaleventLastDay(e) : e.startDate;
    return { start: { date: isoDate(e.startDate) }, end: { date: isoDate(addDuration(lastDay, { days: 1 })) } };
  }
  const dateTime = (storeDateTime: string) => ({
    dateTime: convertDateFormatToString(storeDateTime, DateFormat.StoreDateTime, DateFormat.IsoDateTime),
    timeZone: TIME_ZONE,
  });
  const start = `${e.startDate}${time}00`;
  const minutes = Number(e.durationMinutes) || 60;
  return { start: dateTime(start), end: dateTime(addDuration(start, { minutes }, DateFormat.StoreDateTime)) };
}

/** Google renders `description` as HTML; imported descriptions are already plain text, so all text is treated alike. */
const noMarkup = (text: string): string => text.replace(/</g, '‹').replace(/>/g, '›');

function commentBlock(comments: CommentModel[]): string {
  const lines = comments
    .filter(c => !c.isArchived)
    .sort((a, b) => (b.creationDateTime ?? '').localeCompare(a.creationDateTime ?? ''))
    .slice(0, MAX_COMMENTS)
    .map(c => {
      const attachment = c.attachmentKeys?.length ? ' (Anhang: siehe App)' : '';
      const author = c.authorName ? `${c.authorName}: ` : '';
      return noMarkup(`${author}${shorten(c.description, MAX_COMMENT_LENGTH)}${attachment}`);
    });
  return lines.length ? ['Kommentare', ...lines].join('\n') : '';
}

function description(e: CalEventModel, comments: CommentModel[], appUrl: string): string {
  const organisers = (e.responsiblePersons ?? [])
    .map(p => [p.name1, p.name2].filter(Boolean).join(' ') || p.label)
    .filter(Boolean)
    .join(', ');
  const cap = e.maxAttendees ?? 0;
  const isFull = cap > 0 && splitAttendees(e.attendees, cap).confirmed.length >= cap;
  return [
    noMarkup(e.description ?? ''),
    organisers ? `Organisation: ${noMarkup(organisers)}` : '',
    appUrl ? `Im App öffnen: ${appUrl}${caleventDeepLink(e.okey)}` : '',
    isFull ? 'Warteliste: der Anlass ist voll.' : '',
    commentBlock(comments),
  ].filter(Boolean).join('\n\n');
}

/** How one calevent looks in the member's Google calendar. No attendees are ever written. */
export function toGcalEvent(e: CalEventModel, comments: CommentModel[], appUrl: string): GcalEvent {
  return {
    id: googleEventId(e.okey),
    status: 'confirmed',
    summary: e.state === 'cancelled' ? `Abgesagt: ${e.name}` : e.name,
    description: description(e, comments, appUrl),
    location: getEventLocationName(e) || (e.isOnlineMeeting ? 'Online' : ''),
    ...times(e),
    extendedProperties: { private: { kringKey: e.okey } },
  };
}
