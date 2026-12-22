/** Messages between the player and the presenter view (two windows on the same device, one BroadcastChannel). */
export type PresentationSyncMessage =
  | { type: 'goto'; index: number }
  | { type: 'hello' }
  | { type: 'state'; index: number; auto: boolean };

/** One channel per presentation, so two presentations never steer each other. */
export function presentationChannelName(key: string): string {
  return 'okr-presentation-' + key;
}

/** A message from the channel is untrusted input: only well-formed messages pass. */
export function isSyncMessage(data: unknown): data is PresentationSyncMessage {
  if (typeof data !== 'object' || data === null) return false;
  const m = data as Record<string, unknown>;
  switch (m['type']) {
    case 'hello':
      return true;
    case 'goto':
      return typeof m['index'] === 'number' && Number.isFinite(m['index']);
    case 'state':
      return typeof m['index'] === 'number' && Number.isFinite(m['index']) && typeof m['auto'] === 'boolean';
    default:
      return false;
  }
}
