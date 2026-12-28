import { AiConsent, UserModel } from '@okr/shared-models';

type ConsentFields = Pick<UserModel, 'aiConsent' | 'aiConsentVersion' | 'aiConsentAt'>;

/**
 * True only for a «yes» to this version of the question. No answer, an older answer and a missing user all mean no.
 * Client and Cloud Functions decide with the same function.
 */
export function hasAiConsent(user: Partial<ConsentFields> | undefined, version: string): boolean {
  return version !== '' && user?.aiConsent === 'granted' && user.aiConsentVersion === version;
}

/** True while the user has answered neither yes nor no to this version. Legacy docs lack the fields. */
export function needsAiConsent(user: Partial<ConsentFields> | undefined, version: string): boolean {
  return !user?.aiConsent || user.aiConsentVersion !== version;
}

export function aiConsentPatch(consent: Exclude<AiConsent, ''>, version: string, now: string): ConsentFields {
  return { aiConsent: consent, aiConsentVersion: version, aiConsentAt: now };
}
