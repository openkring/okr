/**
 * Spec 1.226 — the pure part of the organiser message (`notifyCaleventOrganiser`) and the organiser
 * reminder (`runCaleventOrganiserReminders`). No Firestore here, so all of it is unit-tested.
 */
import { addDuration, convertDateFormatToString, DateFormat } from '@okr/shared-util-core';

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
/**
 * The caller made the latest organiser change (`organiserChangedBy`, which the rules let a client set only to its
 * own key and only on a save that changes the organisers). Lets an organiser who handed the duty on and removed
 * themselves still message the new one.
 */
export function madeLatestOrganiserChange(ev: Doc | undefined, personKey: string): boolean {
  return !!personKey && ev?.['organiserChangedBy'] === personKey;
}

export function messageableRecipients(events: Doc[], personKeys: string[]): string[] {
  const organisers = new Set(events.flatMap(organiserKeysOf));
  return personKeys.filter((k) => organisers.has(k));
}

/**
 * Due today: not archived, not cancelled, not sent yet, someone to remind — and the stored date really is
 * `startDate − organiserReminderDays` (1–30). The fields are client-written: a hand-set reminder date that
 * does not follow from the event is not trusted (it would turn the job into a free «send today» button).
 */
export function isReminderDue(ev: Doc | undefined, today: string): boolean {
  if (!ev || ev['isArchived'] === true || ev['state'] === 'cancelled') return false;
  if (typeof ev['organiserReminderSentAt'] === 'string' && ev['organiserReminderSentAt'] !== '') return false;
  const days = ev['organiserReminderDays'];
  if (!(typeof days === 'number' && Number.isInteger(days) && days >= 1 && days <= 30)) return false;
  const startDate = typeof ev['startDate'] === 'string' ? ev['startDate'] : '';
  if (!/^\d{8}$/.test(startDate) || ev['organiserReminderDate'] !== today) return false;
  if (addDuration(startDate, { days: -days }) !== today) return false;
  if (typeof ev['columnLabel'] === 'string' && ev['columnLabel'] !== '') return false; // poll column header, not a date
  return organiserKeysOf(ev).length > 0;
}

/** The sender is always named: the text is free, so the recipient must see who wrote it. */
export function messageWithSender(senderName: string, message: string): string {
  return `Nachricht von ${senderName || 'einem Mitglied'}:\n\n${message}`;
}

export function reminderText(eventName: string, startDate: string): string {
  const date = startDate ? convertDateFormatToString(startDate, DateFormat.StoreDate, DateFormat.ViewDate, false) : '';
  return `Erinnerung: du bist am ${date} für «${eventName}» zuständig.`;
}
