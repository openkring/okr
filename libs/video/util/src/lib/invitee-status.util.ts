import type { CallInvitee, CallModel } from '@okr/shared-models';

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

/**
 * «Niemand hat abgenommen.» with «Auflegen» (spec 1.187 §6, caller side only): true when the viewer is the
 * caller, somebody was rung, and every invitee other than the caller declined or did not answer — nobody is
 * in the call, ringing within the timeout, or has been in it. A callee never sees it: being in the call with
 * the caller means somebody answered.
 */
export function nobodyAnswered(call: CallModel, viewerKey: string, nowIso: string): boolean {
  if (!viewerKey || viewerKey !== call.callerKey) return false;
  const others = Object.entries(call.invitees ?? {}).filter(([key]) => key !== call.callerKey);
  return others.length > 0 && others.every(([, invitee]) => {
    const status = inviteeStatus(invitee, nowIso);
    return status === 'declined' || status === 'noAnswer';
  });
}

/** Whether a chat call ended as a missed call for the room (spec 1.187 §8). */
export type MissedCallOutcome = 'missed' | 'not-missed' | 'open';

/**
 * The «Verpasster Video-Anruf von <Name>» decision, made on the caller's device once the call view is closed. Read
 * from the document's final states only (the caller's `leaveVideoCall` turns invitees still ringing into `cancelled`
 * or `missed`), never from the clock: `missed` when every invitee other than the caller declined, missed or was
 * cancelled; `not-missed` once anybody joined (even if they left again), for anybody but the caller, and when nobody
 * was rung at all (a big room — its «beitreten» notice says enough); `open` while the document still shows somebody
 * ringing — the caller's leave has not landed yet, or the call went on in another tab.
 */
export function missedCallOutcome(call: CallModel, viewerKey: string): MissedCallOutcome {
  if (!viewerKey || viewerKey !== call.callerKey) return 'not-missed';
  const others = Object.entries(call.invitees ?? {}).filter(([key]) => key !== call.callerKey).map(([, inv]) => inv.state);
  if (others.length === 0) return 'not-missed';
  if (others.some((s) => s === 'accepted' || s === 'left')) return 'not-missed';
  if (others.some((s) => s === 'ringing')) return 'open';
  return 'missed';
}
