import { UserModel } from '@okr/shared-models';
import { hasRole } from '@okr/shared-util-core';

/**
 * One rule for both sides: the route guard of `/flighttracker` and the callable `getFlightInfo`.
 * Every registered user (owner ruling 2026-12-23). Which tenants have the feature at all is the `mobility`
 * block's rollout (bkg only), which gates the route and the menu row.
 * Every flight search spends the paid aviation API that all tenants share.
 */
export function canUseFlightTracker(user: Pick<UserModel, 'roles' | 'tenants'> | undefined): boolean {
  return !!user && hasRole('registered', user as UserModel);
}
