import { PersonModel } from '@okr/shared-models';
import { DateAnalysisRow } from '@okr/shared-util-core';

/**
 * The persons who belong to the given kind of date, with that date ('' when it is not known):
 * - birth: every person, the deceased included
 * - death: the deceased persons
 * A technical person (`isSystem`, e.g. a kiosk) is no human and never listed.
 * `vaultDates` holds the dates of that kind by person key.
 */
export function personDateCandidates(persons: PersonModel[], kind: 'birth' | 'death', vaultDates: ReadonlyMap<string, string>): DateAnalysisRow[] {
  return persons
    .filter((p) => p.isSystem !== true && (kind === 'birth' || p.isDeceased === true || vaultDates.has(p.okey)))
    .map((p) => ({ id: p.okey, avatarKey: `person.${p.okey}`, firstName: p.firstName, name: p.lastName, date: vaultDates.get(p.okey) ?? '' }));
}
