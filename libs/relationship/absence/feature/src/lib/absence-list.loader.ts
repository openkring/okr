import type { Type } from '@angular/core';

import type { AbsenceList } from './absence-list';

/**
 * Loader for the route (lazy-loading skill, rule 3): the profile imports this barrel statically, so an `import()` of the
 * barrel would put the list into the profile's chunk.
 */
export async function loadAbsenceList(): Promise<Type<AbsenceList>> {
  return (await import('./absence-list')).AbsenceList;
}
