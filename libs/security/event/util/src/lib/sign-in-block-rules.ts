import type { Roles } from '@okr/shared-models';

/** The operator lets one user sign in from one country until a time (ISO 8601 UTC). */
export interface Permit { country: string; until: string }

export interface SignInBlockFacts {
  /** the tenant refuses such sign-ins (`app-config.security.blockForeignSignIn`) */
  optedIn: boolean;
  roles: Roles | undefined;
  /** ISO-2, '' when unknown */
  country: string;
  allowedCountries: readonly string[];
  permits: readonly Permit[];
  /** ISO 8601 UTC */
  now: string;
}

/** Only admins and privileged users are ever blocked; like in the Firestore rules only `true` counts. */
export const isBlockableRole = (roles: Roles | undefined): boolean => roles?.admin === true || roles?.privileged === true;

export const isRunningPermit = (p: Permit, now: string): boolean => Date.parse(p.until) > Date.parse(now);

/**
 * Refuse this sign-in (spec 1.228, Plan F)? Only in a tenant that has opted in, for an admin or a privileged user, from a known
 * country outside the allowed ones for which no permit runs. Pure.
 */
export function shouldBlockSignIn(f: SignInBlockFacts): boolean {
  return f.optedIn && isBlockableRole(f.roles) && f.country !== '' && !f.allowedCountries.includes(f.country)
    && !f.permits.some((p) => p.country === f.country && isRunningPermit(p, f.now));
}
