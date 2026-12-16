/** What «Daten extrahieren» saved on the person or organisation itself, while its edit form may be open. */
export interface SubjectChange {
  /** the stored notes right before and after the summary was added */
  notesBefore?: string;
  notes?: string;
  dateOfBirth?: string;
  dateOfFoundation?: string;
}

interface SubjectFields { notes?: string; dateOfBirth?: string; dateOfFoundation?: string }

/**
 * Brings an open edit form up to date. The form holds its own copy of the record, so saving it later would write the old
 * notes and the empty date over what was just stored. What the user has typed meanwhile stays; applying a change twice
 * has no further effect.
 */
export function applySubjectChange<T extends SubjectFields>(form: T, change: SubjectChange): T {
  const result = { ...form };
  if (change.dateOfBirth && !form.dateOfBirth) result.dateOfBirth = change.dateOfBirth;
  if (change.dateOfFoundation && !form.dateOfFoundation) result.dateOfFoundation = change.dateOfFoundation;
  if (change.notes !== undefined) result.notes = mergeNotes(form.notes ?? '', change.notesBefore ?? '', change.notes);
  return result;
}

/** Two runs in the same open form: together they lead from the record the form was opened with to the latest one. */
export function joinSubjectChanges(first: SubjectChange, second: SubjectChange): SubjectChange {
  const notesBefore = first.notes !== undefined ? first.notesBefore : second.notesBefore;
  return { ...first, ...second, ...(notesBefore !== undefined && { notesBefore }) };
}

/** Carries over what lies between the lines both versions share: a new block is appended, a replaced one swapped in place. */
function mergeNotes(form: string, before: string, after: string): string {
  if (form === before) return after;
  const old = before.split('\n');
  const now = after.split('\n');
  const shorter = Math.min(old.length, now.length);
  let start = 0;
  while (start < shorter && old[start] === now[start]) start++;
  let end = 0;
  while (end < shorter - start && old[old.length - 1 - end] === now[now.length - 1 - end]) end++;
  const removed = old.slice(start, old.length - end).join('\n').trim();
  const added = now.slice(start, now.length - end).join('\n').trim();
  if (!added || form.includes(added)) return form;
  if (removed && form.includes(removed)) return form.replace(removed, () => added);
  return form.trim() ? `${form.trimEnd()}\n\n${added}` : added;
}
