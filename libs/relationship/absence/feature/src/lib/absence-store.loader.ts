import type { AbsenceStore } from './absence.store';

/**
 * Loader for `AbsenceStore` (lazy-loading skill, rule 3): `import('@okr/relationship-absence-feature')` binds the whole
 * barrel wherever eager code imports it statically; this relative import stays a chunk of its own.
 */
export async function loadAbsenceStore(): Promise<typeof AbsenceStore> {
  return (await import('./absence.store')).AbsenceStore;
}
