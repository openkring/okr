import type { CallInvitee } from '@okr/shared-models';

import { VIDEO_RING_TIMEOUT_MS } from './video-gate.util';

/** What the status strip of a call shows for one invitee (spec 1.187 §6, caller side). */
export type InviteeStatus = 'ringing' | 'joined' | 'declined' | 'noAnswer' | 'left';

/**
 * The strip's status of one invitee at `nowIso`. The server marks an unanswered invitee `missed` only
 * lazily (on the next callable that touches the call), so «keine Antwort» is decided here from
 * `invitedAt` + the ring timeout, without waiting for it. A `cancelled` invitee (the caller hung up
 * before anybody answered) never answered either.
 */
export function inviteeStatus(invitee: CallInvitee, nowIso: string): InviteeStatus {
  switch (invitee.state) {
    case 'accepted': return 'joined';
    case 'declined': return 'declined';
    case 'left': return 'left';
    case 'ringing': {
      const elapsed = Date.parse(nowIso) - Date.parse(invitee.invitedAt);
      // NaN (an unreadable date) compares false: shown as «keine Antwort», never as ringing forever
      return elapsed < VIDEO_RING_TIMEOUT_MS ? 'ringing' : 'noAnswer';
    }
    default: return 'noAnswer';   // missed, cancelled
  }
}
