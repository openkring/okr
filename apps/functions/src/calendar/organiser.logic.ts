/**
 * Spec 1.226 — the pure part of the organiser message (`notifyCaleventOrganiser`) and the organiser
 * reminder (`runCaleventOrganiserReminders`). No Firestore here, so all of it is unit-tested.
 */
import { convertDateFormatToString, DateFormat } from '@okr/shared-util-core';

/** Same cap as ORGANISER_MESSAGE_MAX in @okr/calendar-calevent-util. */
export const ORGANISER_MESSAGE_MAX = 2000;
export const ORGANISER_MAX_EVENTS = 100;
export const ORGANISER_MAX_PERSONS = 10;

type Doc = Record<string, any>;

export interface OrganiserMessageInput { caleventKeys: string[]; personKeys: string[]; message: string }

const isKey = (k: unknown): k is string => typeof k === 'string' && k.length > 0 && k.length <= 64 && !k.includes('/');

/** undefined = refuse as 'invalid'. Keys are de-duplicated; the message is trimmed. */
export function validateOrganiserMessageInput(raw: unknown): OrganiserMessageInput | undefined {
  const r = (raw ?? {}) as Doc;
  const caleventKeys = Array.isArray(r['caleventKeys']) ? [...new Set(r['caleventKeys'] as unknown[])] : [];
  const personKeys = Array.isArray(r['personKeys']) ? [...new Set(r['personKeys'] as unknown[])] : [];
  const message = typeof r['message'] === 'string' ? r['message'].trim() : '';
  if (caleventKeys.length === 0 || caleventKeys.length > ORGANISER_MAX_EVENTS || !caleventKeys.every(isKey)) return undefined;
  if (personKeys.length === 0 || personKeys.length > ORGANISER_MAX_PERSONS || !personKeys.every(isKey)) return undefined;
  if (!message || message.length > ORGANISER_MESSAGE_MAX) return undefined;
  return { caleventKeys: caleventKeys as string[], personKeys: personKeys as string[], message };
}

export const organiserKeysOf = (ev: Doc | undefined): string[] =>
  ((ev?.['responsiblePersons'] ?? []) as Doc[]).map((p) => p?.['key']).filter(isKey);

/**
 * Only organisers of the named events may be messaged: the callable is not a general mail relay.
 * A person must be organiser of at least one of the (already tenant-checked) events.
 */
export function messageableRecipients(events: Doc[], personKeys: string[]): string[] {
  const organisers = new Set(events.flatMap(organiserKeysOf));
  return personKeys.filter((k) => organisers.has(k));
}

/** Due today: not archived, not cancelled, not sent yet, someone to remind. The date match is the query's. */
export function isReminderDue(ev: Doc | undefined): boolean {
  if (!ev || ev['isArchived'] === true || ev['state'] === 'cancelled') return false;
  if (typeof ev['organiserReminderSentAt'] === 'string' && ev['organiserReminderSentAt'] !== '') return false;
  if (!(typeof ev['organiserReminderDays'] === 'number' && ev['organiserReminderDays'] > 0)) return false;
  if (typeof ev['columnLabel'] === 'string' && ev['columnLabel'] !== '') return false; // poll column header, not a date
  return organiserKeysOf(ev).length > 0;
}

export function reminderText(eventName: string, startDate: string): string {
  const date = startDate ? convertDateFormatToString(startDate, DateFormat.StoreDate, DateFormat.ViewDate, false) : '';
  return `Erinnerung: du bist am ${date} für «${eventName}» zuständig.`;
}
