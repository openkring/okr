import { normalizeAhv } from '@okr/shared-util-core';

import { PersonFormModel, SensitiveChannel, SensitivePersonData } from './person-form.model';

type SensitiveFields = Pick<PersonFormModel, 'ssnId' | 'dateOfBirth' | 'dateOfDeath'>;

const CHANNELS: SensitiveChannel[] = ['ssn', 'dob', 'dod'];

/**
 * The sensitive values to send to the addresses vault when a person is saved: only what the user changed.
 * There, '' erases the stored value and an absent channel leaves it alone, so a value that could not be loaded
 * must never look like one the user has cleared.
 * @param edited the form; a field that is undefined was never filled and is not sent
 * @param loaded the values the form started from; undefined or '' when there is none or it could not be read
 */
export function changedSensitive(edited: SensitiveFields, loaded: SensitivePersonData): SensitivePersonData {
  const changed: SensitivePersonData = {};
  if (edited.ssnId !== undefined) {
    const ssn = normalizeAhv(edited.ssnId);   // undefined for an incomplete number
    if (ssn !== undefined && ssn !== normalizeAhv(loaded.ssn)) changed.ssn = ssn;
  }
  if (edited.dateOfBirth !== undefined && edited.dateOfBirth !== (loaded.dob ?? '')) changed.dob = edited.dateOfBirth;
  if (edited.dateOfDeath !== undefined && edited.dateOfDeath !== (loaded.dod ?? '')) changed.dod = edited.dateOfDeath;
  return changed;
}

/** A copy of the form in which only the changed sensitive fields are left, for a caller that saves with PersonService.update. */
export function withChangedSensitive<T extends SensitiveFields>(form: T, loaded: SensitivePersonData): T {
  const { ssn, dob, dod } = changedSensitive(form, loaded);
  const result = { ...form };
  delete result.ssnId;
  delete result.dateOfBirth;
  delete result.dateOfDeath;
  if (ssn !== undefined) result.ssnId = ssn;
  if (dob !== undefined) result.dateOfBirth = dob;
  if (dod !== undefined) result.dateOfDeath = dod;
  return result;
}

/**
 * Writes the changed sensitive values one by one. The returned `saved` is what the next save compares with: it moves
 * for exactly the channels that were written, whatever happens to the others or to the rest of the same save.
 * @param write stores the value, or erases it for ''; answers false when the vault was not changed
 */
export async function saveChangedSensitive(
  edited: SensitiveFields, loaded: SensitivePersonData, write: (channel: SensitiveChannel, value: string) => Promise<boolean>,
): Promise<{ isSaved: boolean; saved: SensitivePersonData }> {
  const changed = changedSensitive(edited, loaded);
  const saved = { ...loaded };
  let isSaved = true;
  for (const channel of CHANNELS) {
    const value = changed[channel];
    if (value === undefined) continue;
    if (await write(channel, value)) saved[channel] = value;
    else isSaved = false;
  }
  return { isSaved, saved };
}
