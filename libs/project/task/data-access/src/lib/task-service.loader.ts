import type { Type } from '@angular/core';

import type { TaskService } from './task.service';

/**
 * Loader for `TaskService` (lazy-loading skill, rule 3): `import('@okr/project-task-data-access')` binds the whole
 * barrel wherever eager code imports it statically; this relative import stays a chunk of its own.
 */
export async function loadTaskService(): Promise<Type<TaskService>> {
  return (await import('./task.service')).TaskService;
}
