import { UserModel } from '@okr/shared-models';

/** True while the user has not accepted this version of the terms of use. Legacy docs coalesce to ''. */
export function needsTermsAcceptance(user: Pick<UserModel, 'termsAcceptedVersion'>, version: string): boolean {
  if (version === '') return false;
  return (user.termsAcceptedVersion ?? '') !== version;
}

export function acceptTermsPatch(version: string, now: string): Pick<UserModel, 'termsAcceptedVersion' | 'termsAcceptedAt'> {
  return { termsAcceptedVersion: version, termsAcceptedAt: now };
}
