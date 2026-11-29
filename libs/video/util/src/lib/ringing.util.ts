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
