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

import { Parser } from 'htmlparser2';
import ICAL from 'ical.js';

import { DESCRIPTION_LENGTH, LONG_NAME_LENGTH, NAME_LENGTH } from '@okr/shared-constants';
import { AvatarInfo } from '@okr/shared-models';
import { addDuration, freeTextLocationAvatar, zurichStoreDateTime } from '@okr/shared-util-core';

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

/** Overridable budgets — tests only; production uses the defaults. */
export interface ParseLimits {
  maxIterations?: number;
  maxMillis?: number;
  now?: () => number;
}

export interface ParsedFeed {
  drafts: ExternalDraft[];
  /** VEVENTs without UID or DTSTART, or whose values could not be read */
  skipped: number;
  /**
   * true when the result is incomplete: more than MAX_EXTERNAL_DRAFTS occurrences in the window, or the
   * iteration / time budget ran out before every rule was expanded
   */
  truncated: boolean;
}

/** Upper bound of drafts one feed may produce (spec E8). */
export const MAX_EXTERNAL_DRAFTS = 2000;
/**
 * Rule occurrences walked for the WHOLE feed. A daily rule from 1970 needs ~21 000 to reach 2028; ical.js
 * walks ~150 000 per second, so this is about 2 s of work.
 */
export const MAX_FEED_ITERATIONS = 300_000;
/** Wall-clock budget of one parse, checked between occurrences — the backstop behind the iteration budget. */
export const MAX_PARSE_MILLIS = 5_000;
/** Raw DESCRIPTION read at most; HTML is converted from this prefix only. */
const RAW_DESCRIPTION_LENGTH = 4 * DESCRIPTION_LENGTH;
/** Sub-daily frequencies are never a club calendar and would explode the expansion: the event is skipped. */
const SKIPPED_FREQUENCIES = new Set(['SECONDLY', 'MINUTELY', 'HOURLY']);
/** Longest month (Feb counted as 29) — a BYMONTHDAY beyond it in every BYMONTH month matches no date. */
const MAX_MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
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
export function parseFeed(ics: string, window: { from: string; to: string }, calendarKey: string, limits: ParseLimits = {}): ParsedFeed {
  const now = limits.now ?? Date.now;
  const deadline = now() + (limits.maxMillis ?? MAX_PARSE_MILLIS);
  let iterationsLeft = limits.maxIterations ?? MAX_FEED_ITERATIONS;
  const drafts = new Map<string, ExternalDraft>();
  const texts = new Map<IcalComponent, TextFields>();
  let skipped = 0;
  let truncated = false;

  /** false once the feed budget is used up; the result is then marked truncated, never silently short */
  const spend = (): boolean => {
    if (--iterationsLeft < 0 || now() > deadline) truncated = true;
    return !truncated;
  };

  const add = (event: IcalEvent, start: IcalTime, end: IcalTime | null, uid: string, rid: string): void => {
    const time = timing(start, end);
    if (time.startDate > window.to || lastDay(time) < window.from) return; // window first, then build
    const okey = externalOkey(calendarKey, uid, rid);
    if (!drafts.has(okey) && drafts.size >= MAX_EXTERNAL_DRAFTS) {
      truncated = true;
      return;
    }
    let fields = texts.get(event.component);
    if (!fields) texts.set(event.component, (fields = textFields(event.component)));
    const draft: Omit<ExternalDraft, 'okey' | 'contentHash'> = { externalUid: rid ? `${uid}#${rid}` : uid, ...fields, ...time };
    drafts.set(okey, { okey, contentHash: contentHash(draft), ...draft }); // a later copy (an override) wins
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
    if (truncated) break;
    try {
      if (group.master && !isExpandable(group.master)) {
        skipped++;
        continue;
      }
      const matched = new Set<string>();
      if (group.master) {
        const event = new ICAL.Event(group.master);
        for (const override of group.overrides) event.relateException(override);
        if (!event.isRecurring()) {
          add(event, event.startDate, event.endDate, uid, '');
        } else {
          const it = event.iterator();
          let next: IcalTime | null;
          while (spend() && (next = it.next())) {
            if (wallClock(next).date > window.to) break;
            const details = event.getOccurrenceDetails(next);
            if (details.item !== event) matched.add(recurrenceKey(details.item.recurrenceId));
            add(details.item, details.startDate, details.endDate, uid, recurrenceKey(next));
            if (truncated) break;
          }
        }
      }
      // overrides without a master, or whose occurrence the rule did not reach: each is its own event
      for (const override of group.overrides) {
        if (truncated) break;
        const event = new ICAL.Event(override);
        const rid = recurrenceKey(event.recurrenceId);
        if (!matched.has(rid)) add(event, event.startDate, event.endDate, uid, rid);
      }
    } catch {
      skipped++;
    }
  }

  return { drafts: [...drafts.values()], skipped, truncated };
}

/**
 * false for rules this import does not expand: sub-daily frequencies, and BYMONTH/BYMONTHDAY combinations
 * no date satisfies (e.g. 30 February). ical.js searches the latter forever inside ONE `next()` call, where
 * no budget check can interrupt it, so they must be refused before the iterator is built.
 */
function isExpandable(vevent: IcalComponent): boolean {
  for (const prop of vevent.getAllProperties('rrule')) {
    const rule = prop.getFirstValue() as InstanceType<typeof ICAL.Recur>;
    if (SKIPPED_FREQUENCIES.has(rule.freq)) return false;
    const monthDays = numbers(rule.parts['BYMONTHDAY']);
    if (monthDays.length === 0) continue;
    const months = numbers(rule.parts['BYMONTH']);
    const maxDays = (months.length ? months : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]).map(m => MAX_MONTH_DAYS[m - 1] ?? 0);
    if (!monthDays.some(d => maxDays.some(max => d !== 0 && Math.abs(d) <= max))) return false;
  }
  return true;
}

function numbers(value: unknown): number[] {
  return (Array.isArray(value) ? value : value == null ? [] : [value]).map(Number).filter(Number.isFinite);
}

function readCalendars(ics: string): IcalComponent[] {
  const jcal = ICAL.parse(ics) as unknown[];
  const roots = Array.isArray(jcal[0]) ? (jcal as unknown[][]) : [jcal];
  return roots.map(root => new ICAL.Component(root as unknown[]));
}

type TextFields = Pick<ExternalDraft, 'name' | 'description' | 'locations' | 'url' | 'state'>;

/** The text fields of one VEVENT — computed once per component, not per occurrence. */
function textFields(component: IcalComponent): TextFields {
  const location = text(component.getFirstPropertyValue('location')).trim();
  const url = text(component.getFirstPropertyValue('url')).trim();
  const status = text(component.getFirstPropertyValue('status')).trim().toUpperCase();
  return {
    name: text(component.getFirstPropertyValue('summary')).trim().slice(0, NAME_LENGTH),
    description: plainText(text(component.getFirstPropertyValue('description')).slice(0, RAW_DESCRIPTION_LENGTH)).slice(0, DESCRIPTION_LENGTH),
    locations: location ? [freeTextLocationAvatar(location.slice(0, LONG_NAME_LENGTH))] : [],
    url: url.startsWith('https://') ? url : '',
    state: status === 'CANCELLED' ? 'cancelled' : 'definitive',
  };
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

function lastDay(draft: Pick<ExternalDraft, 'startDate' | 'endDate'>): string {
  return draft.endDate && draft.endDate > draft.startDate ? draft.endDate : draft.startDate;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

const BLOCK_TAGS = new Set(['p', 'div', 'ul', 'ol', 'table', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const LINE_TAGS = new Set(['li', 'tr']);
const SKIPPED_TAGS = new Set(['script', 'style']);

/** HTML descriptions (Outlook, Google) become plain text; a plain description stays as written. */
function plainText(value: string): string {
  return /<[a-z!/]/i.test(value) ? htmlToPlainText(value) : value.trim();
}

/** Linear-time HTML → text with htmlparser2 (no regex over the markup). */
function htmlToPlainText(html: string): string {
  let out = '';
  let skipDepth = 0;
  const parser = new Parser(
    {
      onopentag(name) {
        if (SKIPPED_TAGS.has(name)) skipDepth++;
        else if (name === 'br') out += '\n';
        else if (name === 'li') out += '- ';
      },
      ontext(data) {
        if (skipDepth === 0) out += data;
      },
      onclosetag(name) {
        if (SKIPPED_TAGS.has(name)) skipDepth = Math.max(0, skipDepth - 1);
        else if (LINE_TAGS.has(name)) out += '\n';
        else if (BLOCK_TAGS.has(name)) out += '\n\n';
      },
    },
    { decodeEntities: true },
  );
  parser.write(html);
  parser.end();
  const lines = out.split('\n').map(line => line.trimEnd());
  const kept: string[] = [];
  for (const line of lines) if (line !== '' || (kept.length > 0 && kept[kept.length - 1] !== '')) kept.push(line); // at most one blank line
  return kept.join('\n').trim();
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
