import type { CallModel } from '@okr/shared-models';

import { inviteeStatus } from './invitee-status.util';

/**
 * The call the ringing screen shows for `myKey` at `nowIso` (spec 1.187 §6): of the calls whose invitee entry for
 * me is still `ringing` and younger than the ring timeout, the one that rang me last. `undefined` closes the
 * screen — answered on another device, cancelled, or 45 s passed without anything being written (the server marks
 * `missed` only lazily, so the host re-evaluates this every second while a call is shown).
 */
export function ringingCallToShow(calls: CallModel[], myKey: string, nowIso: string): CallModel | undefined {
  if (!myKey) return undefined;
  let best: CallModel | undefined;
  let bestAt = Number.NEGATIVE_INFINITY;
  for (const call of calls) {
    const mine = call.invitees?.[myKey];
    if (!mine || inviteeStatus(mine, nowIso) !== 'ringing') continue;
    const invitedAt = Date.parse(mine.invitedAt);
    if (invitedAt > bestAt) {
      best = call;
      bestAt = invitedAt;
    }
  }
  return best;
}

/**
 * Ruling R13: while a call view is open on this device, no ringing screen covers it (and «Annehmen» could not stack
 * a second conference). The invitee simply stays ringing and times out to missed — no automatic decline.
 */
export function shouldShowRinging(call: CallModel | undefined, inCall: boolean): CallModel | undefined {
  return inCall ? undefined : call;
}

/** What the call link page `/call/<callId>` offers (spec 1.187 §8). */
export type CallLinkState = 'ringing' | 'joinable' | 'over';

/**
 * The call link page's state for `myKey`, mirroring what `rejoinVideoCall` admits: `ringing` while my ring has not
 * timed out (the ringing screen answers it, not the page); `joinable` in a call that has not ended when I am in it, left
 * it, or am a member of a big chat room who was never rung (`participantKeys` without an invitee entry); `over` for
 * everything else — ended, gone or unreadable, another tenant's call, declined, missed, or not mine at all.
 */
export function callLinkState(call: CallModel | undefined, myKey: string, tenantId: string, nowIso: string): CallLinkState {
  if (!call || !myKey || call.state === 'ended' || !call.tenants?.includes(tenantId)) return 'over';
  const mine = call.invitees?.[myKey];
  if (!mine) return call.participantKeys?.includes(myKey) ? 'joinable' : 'over';
  if (mine.state === 'ringing') return inviteeStatus(mine, nowIso) === 'ringing' ? 'ringing' : 'over';
  return mine.state === 'accepted' || mine.state === 'left' ? 'joinable' : 'over';
}
