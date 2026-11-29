import type { Type } from '@angular/core';

import type { CalEventEditModal } from './calevent-edit.modal';
import type { CalEventList } from './calevent-list';
import type { CalEventViewModal } from './calevent-view.modal';
import type { YearlyEvents } from './yearly-events';

/**
 * Loaders for the routes and modals of this lib (lazy-loading skill, rule 3). Eager code imports this barrel
 * statically (the calendar section, the calevent store), so `import('@okr/calendar-calevent-feature')` loads nothing
 * lazily and keeps every export of the barrel in the start bundle. These relative imports give each its own chunk.
 */
export async function loadCalEventList(): Promise<Type<CalEventList>> {
  return (await import('./calevent-list')).CalEventList;
}

export async function loadYearlyEvents(): Promise<Type<YearlyEvents>> {
  return (await import('./yearly-events')).YearlyEvents;
}

export async function loadCalEventEditModal(): Promise<Type<CalEventEditModal>> {
  return (await import('./calevent-edit.modal')).CalEventEditModal;
}

export async function loadCalEventViewModal(): Promise<Type<CalEventViewModal>> {
  return (await import('./calevent-view.modal')).CalEventViewModal;
}
