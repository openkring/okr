import type { Type } from '@angular/core';

import type { ActivityList } from './activity-list';

/**
 * Loader for the activity route (lazy-loading skill, rule 3). Eager code imports this barrel statically, so
 * `import('@okr/activity-feature')` would keep the list in the start bundle.
 */
export async function loadActivityList(): Promise<Type<ActivityList>> {
  return (await import('./activity-list')).ActivityList;
}
