import { CalEventModel } from '@okr/shared-models';
import { addDuration, fill } from '@okr/shared-util-core';

/**
 * Spec 1.226 — the organiser of an event: message on change, row on the Terminserie, reminder.
 * All fields are optional on read (legacy events), hence the coalescing everywhere.
 */

export const ORGANISER_REMINDER_MIN_DAYS = 1;
export const ORGANISER_REMINDER_MAX_DAYS = 30;
export const ORGANISER_REMINDER_DEFAULT_DAYS = 3;
/** Cap of the message to a new organiser; the callable enforces the same. */
export const ORGANISER_MESSAGE_MAX = 2000;

/** The fields an organiser-only edit may change (the derived reminder date/marker follow from them). */
const ORGANISER_FIELDS = ['responsiblePersons', 'showOrganiserOnSeries', 'organiserReminderDays', 'organiserReminderDate', 'organiserReminderSentAt', 'organiserChangedBy'] as const;

/** The StoreDate the reminder goes out; '' when there is no reminder or no start date. */
export function organiserReminderDateOf(startDate: string | undefined, days: number | undefined): string {
  const d = days ?? 0;
  if (!startDate || !Number.isInteger(d) || d <= 0) return '';
  return addDuration(startDate, { days: -d });
}

export function organiserKeys(event: Pick<CalEventModel, 'responsiblePersons'> | undefined): string[] {
  return (event?.responsiblePersons ?? []).map(p => p?.key ?? '').filter(Boolean);
}

/** Same set of organisers (order does not matter). */
export function organiserChanged(a: Pick<CalEventModel, 'responsiblePersons'> | undefined, b: Pick<CalEventModel, 'responsiblePersons'> | undefined): boolean {
  const x = [...organiserKeys(a)].sort();
  const y = [...organiserKeys(b)].sort();
  return x.length !== y.length || x.some((k, i) => k !== y[i]);
}

/**
 * The event with its reminder date computed. The sent marker is cleared when the date, the days or the
 * organisers differ from `before` (the stored version), so a moved event is reminded again. When the organisers
 * differ from `before` and `editorKey` is given, `organiserChangedBy` becomes the editor (the rules accept only
 * the caller's own key, and only on a save that changes the organisers).
 */
export function withOrganiserReminder(event: CalEventModel, before?: CalEventModel, editorKey?: string): CalEventModel {
  const organiserReminderDate = organiserReminderDateOf(event.startDate, event.organiserReminderDays);
  const rearm = !before
    || before.startDate !== event.startDate
    || (before.organiserReminderDays ?? 0) !== (event.organiserReminderDays ?? 0)
    || organiserChanged(before, event);
  const stamp = !!before && !!editorKey && organiserChanged(before, event);
  return {
    ...event,
    ...(stamp ? { organiserChangedBy: editorKey } : {}),
    organiserReminderDate,
    organiserReminderSentAt: rearm || !organiserReminderDate ? '' : (event.organiserReminderSentAt ?? ''),
  };
}

/** Persons who became organiser with this save, without the editor themself. */
export function newOrganiserKeys(before: CalEventModel | undefined, after: CalEventModel, selfKey: string): string[] {
  const had = new Set(organiserKeys(before));
  return [...new Set(organiserKeys(after))].filter(k => !had.has(k) && k !== selfKey);
}

function withoutOrganiserFields(event: CalEventModel): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...event };
  for (const field of ORGANISER_FIELDS) delete copy[field];
  return copy;
}

/** Stable JSON: keys sorted at every level, so field order never counts as a change. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_k, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k => [k, (v as Record<string, unknown>)[k]]))
      : v);
}

/**
 * true when the edit changed something, but only organiser fields. Such an edit of a series occurrence is
 * saved on that occurrence alone — no scope question, no decoupling (spec 1.226, series rule).
 */
export function isOrganiserOnlyEdit(before: CalEventModel, after: CalEventModel): boolean {
  if (stable(withoutOrganiserFields(before)) !== stable(withoutOrganiserFields(after))) return false;
  return organiserChanged(before, after)
    || (before.showOrganiserOnSeries ?? false) !== (after.showOrganiserOnSeries ?? false)
    || (before.organiserReminderDays ?? 0) !== (after.organiserReminderDays ?? 0);
}

/** The prefilled message; `template` holds `{firstName}`, `{name}` and `{dates}` (single braces). */
export function organiserMessageDraft(template: string, firstName: string, eventName: string, dates: string[]): string {
  return fill(template, { firstName, name: eventName, dates: dates.join(', ') });
}
