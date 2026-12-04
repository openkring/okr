// apps/functions/src/newsletter/confirm.logic.ts — the pure decision of the confirmation endpoint (spec 1.169 §5.3).

import { toStoreDateTime } from '../srv/zurich-time';
import { NewsletterSignupDoc } from './types';

export type ConfirmOutcome = 'confirm' | 'alreadyConfirmed' | 'invalid' | 'expired';

/**
 * What the confirmation link does. Positive state check: only 'pending' can lead to 'confirm', only
 * 'confirmed' to 'alreadyConfirmed'; any other (unknown) state is invalid. A marketing invitation whose
 * prospect was revoked or erased (`prospectGone`, spec 1.192 §9) is invalid whatever its state: the consent
 * basis is gone, so the old link must neither subscribe nor thank.
 */
export function confirmOutcome(
  signup: NewsletterSignupDoc | undefined, sigOk: boolean, groupOk: boolean, now: Date, prospectGone = false,
): ConfirmOutcome {
  if (!sigOk || !signup || !groupOk || prospectGone) return 'invalid';
  if (signup.state === 'confirmed') return 'alreadyConfirmed';
  if (signup.state !== 'pending') return 'invalid';
  if (toStoreDateTime(now) > signup.expiresAt) return 'expired';
  return 'confirm';
}
