import { AbsenceModel, AvatarInfo, UserModel } from '@okr/shared-models';
import { addIndexElement, fill, getAvatarName, hasRole, nameMatches, prettyFormatDate } from '@okr/shared-util-core';

/**
 * Pure rules of the Abwesenheit. Dates are StoreDate strings (yyyymmdd), both ends inclusive; `today` is passed
 * in by the caller — these functions never read the clock. Person keys are compared in lower case.
 */

/** The id of the feature block `absence`. */
export const ABSENCE_FEATURE_ID = 'absence';

/** A tenant without a stored `enabledFeatures` list has every block on. */
export function isAbsenceEnabledIn(enabledFeatures: unknown): boolean {
  return !Array.isArray(enabledFeatures) || enabledFeatures.includes(ABSENCE_FEATURE_ID);
}

/** The absences of a person that touch the period `from`..`to`; none for an empty key. */
export function absencesBetween(absences: AbsenceModel[], personKey: string | undefined, from: string, to: string): AbsenceModel[] {
  if (!personKey) return [];
  const key = personKey.toLowerCase();
  return absences.filter((a) => (a.personKey ?? '').toLowerCase() === key && a.fromDate <= to && a.toDate >= from);
}

/** The absence covering `date`; of several overlapping ones the one that ends last. */
export function absenceOn(absences: AbsenceModel[], personKey: string | undefined, date: string): AbsenceModel | undefined {
  return absencesBetween(absences, personKey, date, date)
    .reduce<AbsenceModel | undefined>((latest, a) => (!latest || a.toDate > latest.toDate ? a : latest), undefined);
}

/**
 * The absence to warn about when a task goes to a person: the one on the due date, else today's when the task
 * has no due date or is due before the person returns.
 */
export function absenceForTask(
  absences: AbsenceModel[],
  personKey: string | undefined,
  dueDate: string,
  today: string,
): AbsenceModel | undefined {
  const onDueDate = absenceOn(absences, personKey, dueDate);
  if (onDueDate) return onDueDate;
  const now = absenceOn(absences, personKey, today);
  return now && (dueDate === '' || dueDate <= now.toDate) ? now : undefined;
}

/** The list view: filtered by name, day (`''` = any) and person keys (a group), sorted by start, then name. */
export function filterAbsences(
  absences: AbsenceModel[],
  filter: { searchTerm: string; date: string; personKeys?: ReadonlySet<string> },
): AbsenceModel[] {
  const { searchTerm, date } = filter;
  const personKeys = filter.personKeys && new Set([...filter.personKeys].map((key) => key.toLowerCase()));
  return absences
    .filter((a) =>
      nameMatches(getAvatarName(a.person), searchTerm)
      && (!date || (a.fromDate <= date && date <= a.toDate))
      && (!personKeys || personKeys.has((a.personKey ?? '').toLowerCase())))
    .sort((a, b) => a.fromDate.localeCompare(b.fromDate) || getAvatarName(a.person).localeCompare(getAvatarName(b.person)));
}

/** Over: the last day lies before `today`. */
export function isPastAbsence(absence: AbsenceModel, today: string): boolean {
  return absence.toDate < today;
}

/** The current and future ones: the live query may still hold those of yesterday until it is renewed after midnight. */
export function currentAbsences(absences: AbsenceModel[], today: string): AbsenceModel[] {
  return absences.filter((a) => !isPastAbsence(a, today));
}

/** The day a list may be filtered by: a day before `today` is refused (`''` = no filter). */
export function absenceDateFilter(date: string, today: string): string {
  return date >= today ? date : '';
}

/** The absences of one person: current and future ones by start, then the past ones, newest first. */
export function sortOwnAbsences(absences: AbsenceModel[], today: string): AbsenceModel[] {
  const coming = absences.filter((a) => !isPastAbsence(a, today)).sort((a, b) => a.fromDate.localeCompare(b.fromDate));
  const past = absences.filter((a) => isPastAbsence(a, today)).sort((a, b) => b.toDate.localeCompare(a.toDate));
  return [...coming, ...past];
}

/** Whether the absence is the user's own. */
export function isOwnAbsence(absence: AbsenceModel, user: UserModel | undefined): boolean {
  return !!user?.personKey && user.personKey.toLowerCase() === absence.personKey?.toLowerCase();
}

/** Who may enter, change or delete an absence: the person themself, privileged or memberAdmin (the rules check the same). */
export function mayChangeAbsence(absence: AbsenceModel, user: UserModel | undefined): boolean {
  if (!user) return false;
  return isOwnAbsence(absence, user) || mayEnterForOthers(user);
}

/** Who may enter, change or delete the absences of other persons. */
export function mayEnterForOthers(user: UserModel | undefined): boolean {
  return !!user && (hasRole('privileged', user) || hasRole('memberAdmin', user));
}

/** A new absence of `person`, starting today; the end has still to be chosen. */
export function newAbsence(tenantId: string, person: AvatarInfo, createdByKey: string, today: string): AbsenceModel {
  const absence = new AbsenceModel(tenantId);
  absence.personKey = person.key;
  absence.person = person;
  absence.createdByKey = createdByKey;
  absence.fromDate = today;
  return absence;
}

/** The search index holds the name only, never the reason. */
export function getAbsenceIndex(absence: AbsenceModel): string {
  return addIndexElement('', 'n', getAvatarName(absence.person));
}

/** Fills {name}, {from} and {to} of a translated text from the absence. */
export function fillAbsenceText(text: string, absence: AbsenceModel): string {
  return fill(text, {
    name: getAvatarName(absence.person),
    from: prettyFormatDate(absence.fromDate),
    to: prettyFormatDate(absence.toDate),
  });
}
