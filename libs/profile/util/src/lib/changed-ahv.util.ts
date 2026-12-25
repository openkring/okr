import { normalizeAhv } from '@okr/shared-util-core';

/**
 * The AHV number to send to the addresses vault when the profile is saved: only what the member changed.
 * There, '' erases the stored number and undefined leaves it alone, so a number that could not be loaded
 * must never look like one the member has cleared.
 * @param edited the value in the form, undefined when the form never had the field
 * @param loaded the value the form started from; undefined or '' when there is none or it could not be read
 * @returns the 13 digits of a new number, '' to erase the loaded one, undefined to change nothing
 */
export function changedAhv(edited: string | undefined, loaded: string | undefined): string | undefined {
  if (edited === undefined) return undefined;
  const next = normalizeAhv(edited);   // undefined for an incomplete number
  return next === normalizeAhv(loaded) ? undefined : next;
}

/**
 * Writes the AHV number if the member changed it. The returned `savedAhv` is what the next save compares with: it moves
 * exactly when the vault was written, whatever happens to the other writes of the same save.
 * @param write stores the 13 digits, or erases the number for ''; answers false when the vault was not changed
 */
export async function saveAhv(
  edited: string | undefined, savedAhv: string | undefined, write: (ssn: string) => Promise<boolean>,
): Promise<{ isSaved: boolean; savedAhv: string | undefined }> {
  const ssn = changedAhv(edited, savedAhv);
  if (ssn === undefined) return { isSaved: true, savedAhv };
  return await write(ssn) ? { isSaved: true, savedAhv: ssn } : { isSaved: false, savedAhv };
}
