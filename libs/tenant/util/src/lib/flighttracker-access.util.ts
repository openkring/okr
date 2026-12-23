import { UserModel } from '@okr/shared-models';
import { hasRole } from '@okr/shared-util-core';

/**
 * One rule for both sides: the route guard of `/flighttracker` and the callable `getFlightInfo`.
 * Every registered user of every tenant (owner ruling 2026-12-23; before that content admins, plus bkg).
 * Every flight search spends the paid aviation API that all tenants share.
 */
export function canUseFlightTracker(user: Pick<UserModel, 'roles' | 'tenants'> | undefined): boolean {
  return !!user && hasRole('registered', user as UserModel);
}
