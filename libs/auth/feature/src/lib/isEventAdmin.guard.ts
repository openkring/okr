import { inject } from '@angular/core';
import { CanActivateFn } from '@angular/router';

import { AppStore } from '@okr/shared-feature';
import { hasRole } from '@okr/shared-util-core';

// privileged OR eventAdmin — the event admin's overview screens (2.109: `invitation/all`).
// hasRole has no union of the two (privileged → [privileged, admin], eventAdmin →
// [eventAdmin, admin]), hence a guard of its own. Direct CanActivateFn, not a factory
// (see isMemberAdminGuard).
export const isEventAdminGuard: CanActivateFn = () => {
  const user = inject(AppStore).currentUser();
  return hasRole('privileged', user) || hasRole('eventAdmin', user);
};
