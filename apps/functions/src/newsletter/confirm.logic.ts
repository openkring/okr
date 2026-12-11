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

/** The thank-you text of the confirm page; it names every newsletter the visitor now receives (spec 1.213 §5.7). */
export function thanksMessage(names: string[]): string {
  const list = names.map((n) => n.trim()).filter((n) => n !== '');
  if (list.length <= 1) return `Danke, du erhältst jetzt den Newsletter ${list[0] ?? ''}.`;
  return `Danke, du erhältst jetzt die Newsletter ${list.slice(0, -1).join(', ')} und ${list[list.length - 1]}.`;
}
