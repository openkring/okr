import { CategoryListModel, PersonModel, WorkrelModel } from '@okr/shared-models';
import { END_FUTURE_DATE_STR } from '@okr/shared-constants';
import { getItemLabel, getTodayStr, isValidAt } from '@okr/shared-util-core';

/** A person who works for an org, with what they do there. */
export type OrgContact = {
  person: PersonModel;
  /** One text or i18n key per work relationship: the function, else the type of the relationship. */
  functions: string[];
};

/**
 * The contacts of every org, by org okey: the persons with an active work relationship to it that is valid today.
 * They are sorted by the `order` of the relationship, then by name; a person with several relationships to the same org is
 * listed once.
 * @param workrels the work relationships of the tenant
 * @param persons the persons who may be offered; a relationship to anybody else is ignored
 * @param types the category `workrel_type`, for the label of a relationship without a function
 */
export function groupOrgContacts(
  workrels: WorkrelModel[], persons: PersonModel[], types?: CategoryListModel, refDate = getTodayStr(),
): Map<string, OrgContact[]> {
  const personsByKey = new Map(persons.map(person => [person.okey, person]));
  const contacts = new Map<string, OrgContact[]>();
  const current = workrels
    .filter(w => w.subjectModelType === 'person' && !!w.objectKey && (w.state || 'active') === 'active'
      // a relationship without an end date is open-ended
      && isValidAt(w.validFrom ?? '', w.validTo || END_FUTURE_DATE_STR, refDate))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0)
      || (a.subjectName2 ?? '').localeCompare(b.subjectName2 ?? '')
      || (a.subjectName1 ?? '').localeCompare(b.subjectName1 ?? ''));

  for (const workrel of current) {
    const person = personsByKey.get(workrel.subjectKey);
    if (!person) continue;
    const orgContacts = contacts.get(workrel.objectKey) ?? [];
    contacts.set(workrel.objectKey, orgContacts);
    let contact = orgContacts.find(c => c.person.okey === person.okey);
    if (!contact) {
      contact = { person, functions: [] };
      orgContacts.push(contact);
    }
    const label = workrel.label?.trim() || (workrel.type === 'custom' ? '' : getItemLabel(types, workrel.type));
    if (label && !contact.functions.includes(label)) contact.functions.push(label);
  }
  return contacts;
}
