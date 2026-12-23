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
/** Allowlist: sub-daily frequencies are never a club calendar and would explode the expansion. */
const EXPANDED_FREQUENCIES = new Set(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']);
/** Larger intervals are typos or traps; 1000 weeks is already ~19 years. */
const MAX_INTERVAL = 1000;
/** Parts a DAILY or WEEKLY rule may not carry: each lets ical.js search without end inside one next(). */
const DAY_RULE_FORBIDDEN_PARTS: readonly RecurPart[] = ['BYWEEKNO', 'BYYEARDAY', 'BYSETPOS', 'BYHOUR', 'BYMINUTE', 'BYSECOND'];
/** The only parts a VTIMEZONE STANDARD/DAYLIGHT rule may carry (besides FREQ=YEARLY, INTERVAL=1, COUNT/UNTIL/WKST). */
const TIMEZONE_RULE_PARTS = new Set<string>(['BYMONTH', 'BYDAY', 'BYMONTHDAY']);
/** ical.js weekDay numbering: SUNDAY = 1. */
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
/** Longest month (Feb counted as 29) — a BYMONTHDAY beyond it in every BYMONTH month matches no date. */
const MAX_MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const OKEY_LENGTH = 20;
/** Longer UIDs are skipped: the UID is stored (`externalUid`) and must not bloat documents (security S3). */
export const MAX_UID_LENGTH = 512;
/** Longer URLs are dropped (security S3). */
export const MAX_URL_LENGTH = 2048;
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
    if (!uid || uid.length > MAX_UID_LENGTH || !vevent.hasProperty('dtstart')) {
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

type IcalRecur = InstanceType<typeof ICAL.Recur>;
type RecurPart = keyof IcalRecur['parts'];

/**
 * false when an RRULE or EXRULE of the event is outside the allowlist. ical.js searches some rules forever
 * inside ONE `next()` call (30 February, `DAILY;INTERVAL=7;BYDAY=TU` from a Monday, `DAILY;BYDAY=1MO`),
 * where no budget check can interrupt it — so they are refused before the iterator is built.
 * `parseFeedIsolated` is the hard backstop for whatever this misses.
 */
function isExpandable(vevent: IcalComponent): boolean {
  const dtstart = vevent.getFirstPropertyValue('dtstart') as IcalTime | null;
  return [...vevent.getAllProperties('rrule'), ...vevent.getAllProperties('exrule')].every(prop => isExpandableRule(prop.getFirstValue() as IcalRecur, dtstart));
}

function isExpandableRule(rule: IcalRecur, dtstart: IcalTime | null): boolean {
  if (!EXPANDED_FREQUENCIES.has(rule.freq)) return false;
  const interval = rule.interval ?? 1;
  if (!Number.isInteger(interval) || interval < 1 || interval > MAX_INTERVAL) return false;
  const byDay = strings(rule.parts['BYDAY']);
  if (rule.freq === 'DAILY' || rule.freq === 'WEEKLY') {
    if (DAY_RULE_FORBIDDEN_PARTS.some(part => strings(rule.parts[part]).length > 0)) return false;
    if (byDay.some(day => /^[+-]?\d/.test(day))) return false; // an ordinal («1MO») only means something per month/year
  }
  // every 7th day is always the same weekday: a BYDAY without DTSTART's weekday matches nothing
  if (rule.freq === 'DAILY' && interval % 7 === 0 && byDay.length > 0 && dtstart && !byDay.includes(WEEKDAYS[dtstart.dayOfWeek() - 1])) return false;
  return monthDaysSatisfiable(rule);
}

/** false when no month of BYMONTH (all when absent) has any of the BYMONTHDAY days (30 February). */
function monthDaysSatisfiable(rule: IcalRecur): boolean {
  const monthDays = numbers(rule.parts['BYMONTHDAY']);
  if (monthDays.length === 0) return true;
  const months = numbers(rule.parts['BYMONTH']);
  const maxDays = (months.length ? months : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]).map(m => MAX_MONTH_DAYS[m - 1] ?? 0);
  return monthDays.some(d => maxDays.some(max => d !== 0 && Math.abs(d) <= max));
}

/**
 * A VTIMEZONE's STANDARD/DAYLIGHT rules are expanded by ical.js too, on every time conversion. Only the
 * shape real zones use passes: FREQ=YEARLY, INTERVAL=1, BYMONTH plus BYDAY or BYMONTHDAY, nothing else.
 */
function isPlainTimezone(vtimezone: IcalComponent): boolean {
  return vtimezone.getAllSubcomponents().every(part =>
    part.getAllProperties('rrule').every(prop => {
      const rule = prop.getFirstValue() as IcalRecur;
      const keys = (Object.keys(rule.parts) as RecurPart[]).filter(key => strings(rule.parts[key]).length > 0);
      return (
        rule.freq === 'YEARLY' &&
        (rule.interval ?? 1) === 1 &&
        keys.every(key => TIMEZONE_RULE_PARTS.has(key)) &&
        keys.includes('BYMONTH') &&
        (keys.includes('BYDAY') || keys.includes('BYMONTHDAY')) &&
        monthDaysSatisfiable(rule)
      );
    }),
  );
}

function numbers(value: unknown): number[] {
  return (Array.isArray(value) ? value : value == null ? [] : [value]).map(Number).filter(Number.isFinite);
}

function strings(value: unknown): string[] {
  return (Array.isArray(value) ? value : value == null ? [] : [value]).map(String);
}

function readCalendars(ics: string): IcalComponent[] {
  const jcal = ICAL.parse(ics) as unknown[];
  const roots = Array.isArray(jcal[0]) ? (jcal as unknown[][]) : [jcal];
  return roots.map(root => {
    const calendar = new ICAL.Component(root as unknown[]);
    // a VTIMEZONE outside the allowlist is dropped: its TZID then reads as Zurich wall clock (unknown TZID)
    for (const vtimezone of calendar.getAllSubcomponents('vtimezone')) {
      let plain = false;
      try {
        plain = isPlainTimezone(vtimezone);
      } catch {
        plain = false;
      }
      if (!plain) calendar.removeSubcomponent(vtimezone);
    }
    return calendar;
  });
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
    url: url.startsWith('https://') && url.length <= MAX_URL_LENGTH ? url : '',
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
  const links: { href: string; start: number }[] = [];
  const parser = new Parser(
    {
      onopentag(name, attribs) {
        if (SKIPPED_TAGS.has(name)) skipDepth++;
        else if (skipDepth > 0) return;
        else if (name === 'br') out += '\n';
        else if (name === 'li') out += '- ';
        else if (name === 'img') out += (attribs['alt'] ?? '').trim();
        else if (name === 'a') links.push({ href: (attribs['href'] ?? '').trim(), start: out.length });
      },
      ontext(data) {
        if (skipDepth === 0) out += data;
      },
      onclosetag(name) {
        if (SKIPPED_TAGS.has(name)) skipDepth = Math.max(0, skipDepth - 1);
        else if (skipDepth > 0) return;
        else if (name === 'a') {
          // like email/html-to-text: «label (href)», the bare href when label and target agree or there is no label
          const link = links.pop();
          if (!link?.href) return;
          const label = out.slice(link.start).trim();
          if (!label) out += link.href;
          else if (label !== link.href) out += ` (${link.href})`;
        } else if (LINE_TAGS.has(name)) out += '\n';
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
