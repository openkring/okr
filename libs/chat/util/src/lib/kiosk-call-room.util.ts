/**
 * Power level `scripts/set-kiosk-call-policy.mjs` (and `setKioskCallRoomPolicy`) require for `m.call.invite` in a
 * kiosk call room. Keep in sync with `KIOSK_CALLER_MIN_POWER_LEVEL` (chat-data-access).
 */
const KIOSK_CALL_INVITE_POWER_LEVEL = 100;

/**
 * A kiosk call room (spec 1.187 §8): the room's `m.room.power_levels` content raises `m.call.invite` to admin level,
 * so only room admins may ring the kiosk. These rooms keep the Matrix call (Logbuch, free, not gated by `video`);
 * every other room gets the Jitsi call. Anything unreadable counts as an ordinary room.
 */
export function isKioskCallRoom(powerLevelsContent: unknown): boolean {
  if (!powerLevelsContent || typeof powerLevelsContent !== 'object') return false;
  const events = (powerLevelsContent as { events?: unknown }).events;
  if (!events || typeof events !== 'object') return false;
  const level = (events as Record<string, unknown>)['m.call.invite'];
  return typeof level === 'number' && level >= KIOSK_CALL_INVITE_POWER_LEVEL;
}

/** What the chat's video button does in the current room (spec 1.187 §8). */
export type ChatVideoCallMode = 'matrix' | 'jitsi' | 'none';

/**
 * The chat's video button: `matrix` in a kiosk call room (Logbuch, free, not gated by `video` — unchanged for every
 * account); `jitsi` in any other room while the `video` block is on (fail-closed), except for a kiosk-only account,
 * which neither calls nor is called on Jitsi; `none` otherwise.
 */
export function chatVideoCallMode(input: { kioskCallRoom: boolean; videoEnabled: boolean; kioskOnly: boolean }): ChatVideoCallMode {
  if (input.kioskCallRoom) return 'matrix';
  return input.videoEnabled && !input.kioskOnly ? 'jitsi' : 'none';
}
