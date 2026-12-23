import { UserModel } from '@okr/shared-models';
import { hasRole } from '@okr/shared-util-core';

/**
 * Tenants whose registered users may use the Flight Tracker (owner ruling 2026-12-23). Everywhere else it stays the
 * content admin's tool (2.109): every search spends the paid aviation API that all tenants share.
 */
export const FLIGHTTRACKER_MEMBER_TENANTS: readonly string[] = ['bkg'];

/** One rule for both sides: the route guard of `/flighttracker` and the callable `getFlightInfo`. */
export function canUseFlightTracker(user: Pick<UserModel, 'roles' | 'tenants'> | undefined): boolean {
  if (!user) return false;
  if (hasRole('contentAdmin', user as UserModel)) return true;
  return hasRole('registered', user as UserModel) && (user.tenants ?? []).some(t => FLIGHTTRACKER_MEMBER_TENANTS.includes(t));
}
