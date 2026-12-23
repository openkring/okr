/**
 * Pure part of the external calendar subscription (spec 1.240 §5.3, §6.2): an ICS feed becomes a list of
 * calevent drafts. No Firestore and no network here — `external-feed.ts` loads the feed and writes.
 *
 * Every occurrence is its own draft (no `seriesId`): a source RRULE is expanded inside the window, with
 * EXDATE and RECURRENCE-ID overrides applied. Times become Europe/Zurich wall clock (calendar skill):
 * a TZID or `Z` time is converted as an instant; a floating time — and a TZID neither the feed's
 * VTIMEZONEs nor ical.js knows — is read as Zurich wall clock.
 */
import { createHash } from 'node:crypto';

import ICAL from 'ical.js';

import { DESCRIPTION_LENGTH, LONG_NAME_LENGTH, NAME_LENGTH } from '@okr/shared-constants';
import { AvatarInfo } from '@okr/shared-models';
import { addDuration, freeTextLocationAvatar, zurichStoreDateTime } from '@okr/shared-util-core';

import { htmlToText } from '../email/html-to-text';

export interface ExternalDraft {
  okey: string;
  externalUid: string;
  contentHash: string;
  name: string;
  description: string;
  locations: AvatarInfo[];
  url: string;
  startDate: string;
  startTime: string;
  fullDay: boolean;
  durationMinutes: number;
  endDate: string;
  state: 'definitive' | 'cancelled';
}

export interface ParsedFeed {
  drafts: ExternalDraft[];
  /** VEVENTs without UID or DTSTART, or whose values could not be read */
  skipped: number;
  /** true when the feed had more than MAX_EXTERNAL_DRAFTS occurrences in the window */
  truncated: boolean;
}

/** Upper bound of drafts one feed may produce (spec E8). */
export const MAX_EXTERNAL_DRAFTS = 2000;
/** Upper bound of rule occurrences walked per event, so a FREQ=MINUTELY rule cannot spin forever. */
const MAX_ITERATIONS = 20000;
const OKEY_LENGTH = 20;
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

type IcalTime = InstanceType<typeof ICAL.Time>;
type IcalEvent = InstanceType<typeof ICAL.Event>;
type IcalComponent = InstanceType<typeof ICAL.Component>;

/** Document id of an imported occurrence: sha256(calendarKey, UID, RECURRENCE-ID) as 20 base62 chars. */
export function externalOkey(calendarKey: string, uid: string, recurrenceId: string): string {
  const digest = createHash('sha256').update(`${calendarKey}\n${uid}\n${recurrenceId}`).digest();
  let n = BigInt('0x' + digest.subarray(0, 16).toString('hex'));
  let out = '';
  for (let i = 0; i < OKEY_LENGTH; i++) {
    out = BASE62[Number(n % 62n)] + out;
    n /= 62n;
  }
  return out;
}

/**
 * Translates an ICS feed into calevent drafts whose start lies in, or that reach into, `window`
 * (inclusive StoreDates). Throws only when the text is not iCalendar at all.
 */
export function parseFeed(ics: string, window: { from: string; to: string }, calendarKey: string): ParsedFeed {
  const drafts = new Map<string, ExternalDraft>();
  let skipped = 0;
  let truncated = false;

  const add = (draft: ExternalDraft): void => {
    if (draft.startDate > window.to || lastDay(draft) < window.from) return;
    if (!drafts.has(draft.okey) && drafts.size >= MAX_EXTERNAL_DRAFTS) {
      truncated = true;
      return;
    }
    drafts.set(draft.okey, draft); // a later copy (an override after its generated occurrence) wins
  };

  // group the VEVENTs by UID: a master (no RECURRENCE-ID) and its overrides
  const groups = new Map<string, { master?: IcalComponent; overrides: IcalComponent[] }>();
  for (const vevent of readCalendars(ics).flatMap(cal => cal.getAllSubcomponents('vevent'))) {
    const uid = String(vevent.getFirstPropertyValue('uid') ?? '').trim();
    if (!uid || !vevent.hasProperty('dtstart')) {
      skipped++;
      continue;
    }
    const group = groups.get(uid) ?? { overrides: [] };
    if (vevent.hasProperty('recurrence-id')) group.overrides.push(vevent);
    else if (!group.master) group.master = vevent;
    else skipped++; // a second master of the same UID: the feed is broken, keep the first
    groups.set(uid, group);
  }

  for (const [uid, group] of groups) {
    try {
      const matched = new Set<string>();
      if (group.master) {
        const event = new ICAL.Event(group.master);
        for (const override of group.overrides) event.relateException(override);
        if (!event.isRecurring()) {
          add(toDraft(event, event.startDate, event.endDate, calendarKey, uid, ''));
        } else {
          const it = event.iterator();
          let next: IcalTime | null;
          for (let i = 0; i < MAX_ITERATIONS && (next = it.next()); i++) {
            if (wallClock(next).date > window.to) break;
            const details = event.getOccurrenceDetails(next);
            const rid = recurrenceKey(next);
            if (details.item !== event) matched.add(recurrenceKey(details.item.recurrenceId));
            add(toDraft(details.item, details.startDate, details.endDate, calendarKey, uid, rid));
          }
        }
      }
      // overrides without a master, or whose occurrence the rule did not reach: each is its own event
      for (const override of group.overrides) {
        const event = new ICAL.Event(override);
        const rid = recurrenceKey(event.recurrenceId);
        if (!matched.has(rid)) add(toDraft(event, event.startDate, event.endDate, calendarKey, uid, rid));
      }
    } catch {
      skipped++;
    }
  }

  return { drafts: [...drafts.values()], skipped, truncated };
}

function readCalendars(ics: string): IcalComponent[] {
  const jcal = ICAL.parse(ics) as unknown[];
  const roots = Array.isArray(jcal[0]) ? (jcal as unknown[][]) : [jcal];
  return roots.map(root => new ICAL.Component(root as unknown[]));
}

function toDraft(event: IcalEvent, start: IcalTime, end: IcalTime | null, calendarKey: string, uid: string, rid: string): ExternalDraft {
  const component = event.component;
  const location = text(component.getFirstPropertyValue('location')).trim();
  const url = text(component.getFirstPropertyValue('url')).trim();
  const status = text(component.getFirstPropertyValue('status')).trim().toUpperCase();

  const draft: Omit<ExternalDraft, 'okey' | 'contentHash'> = {
    externalUid: rid ? `${uid}#${rid}` : uid,
    name: text(component.getFirstPropertyValue('summary')).trim().slice(0, NAME_LENGTH),
    description: plainText(text(component.getFirstPropertyValue('description'))).slice(0, DESCRIPTION_LENGTH),
    locations: location ? [freeTextLocationAvatar(location.slice(0, LONG_NAME_LENGTH))] : [],
    url: url.startsWith('https://') ? url : '',
    ...timing(start, end),
    state: status === 'CANCELLED' ? 'cancelled' : 'definitive',
  };
  return { okey: externalOkey(calendarKey, uid, rid), contentHash: contentHash(draft), ...draft };
}

type Timing = Pick<ExternalDraft, 'startDate' | 'startTime' | 'fullDay' | 'durationMinutes' | 'endDate'>;

function timing(start: IcalTime, end: IcalTime | null): Timing {
  if (start.isDate) {
    const startDate = dateOf(start);
    // ICS DTEND of a date-only event is exclusive; calevent endDate is inclusive and only for multi-day events
    const last = end && end.isDate && dateOf(end) > startDate ? addDuration(dateOf(end), { days: -1 }) : startDate;
    return { startDate, startTime: '', fullDay: true, durationMinutes: 1440, endDate: last > startDate ? last : '' };
  }
  const from = wallClock(start);
  const durationMinutes = end ? Math.max(0, Math.round((end.toUnixTime() - start.toUnixTime()) / 60)) : 0;
  let endDate = '';
  if (end && durationMinutes > 0) {
    const to = wallClock(end);
    const last = to.time === '00:00' ? addDuration(to.date, { days: -1 }) : to.date; // ending at midnight ends the day before
    if (last > from.date) endDate = last;
  }
  return { startDate: from.date, startTime: from.time, fullDay: false, durationMinutes, endDate };
}

function isFloating(t: IcalTime): boolean {
  return !t.zone || t.zone === ICAL.Timezone.localTimezone || t.zone.tzid === 'floating';
}

/** Europe/Zurich wall clock of a date-time: converted when it is an instant, taken as is when floating. */
function wallClock(t: IcalTime): { date: string; time: string } {
  if (t.isDate) return { date: dateOf(t), time: '' };
  if (isFloating(t)) return { date: dateOf(t), time: `${pad(t.hour)}:${pad(t.minute)}` };
  const s = zurichStoreDateTime(t.toJSDate());
  return { date: s.slice(0, 8), time: `${s.slice(8, 10)}:${s.slice(10, 12)}` };
}

/** RECURRENCE-ID in a form that does not depend on how the feed wrote it (UTC for instants). */
function recurrenceKey(t: IcalTime): string {
  if (t.isDate) return dateOf(t);
  const u = isFloating(t) ? t : t.convertToZone(ICAL.Timezone.utcTimezone);
  return `${dateOf(u)}T${pad(u.hour)}${pad(u.minute)}${pad(u.second)}${isFloating(t) ? '' : 'Z'}`;
}

function dateOf(t: IcalTime): string {
  return `${t.year}${pad(t.month)}${pad(t.day)}`;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function lastDay(draft: ExternalDraft): string {
  return draft.endDate && draft.endDate > draft.startDate ? draft.endDate : draft.startDate;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

/** HTML descriptions (Outlook, Google) become plain text; a plain description stays as written. */
function plainText(value: string): string {
  return /<[a-z!/][^>]*>/i.test(value) ? htmlToText(value) : value.trim();
}

function contentHash(draft: Omit<ExternalDraft, 'okey' | 'contentHash'>): string {
  return createHash('sha256').update(stableStringify(draft)).digest('hex');
}

/** JSON with sorted object keys, so the hash does not depend on property order. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map(k => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}
