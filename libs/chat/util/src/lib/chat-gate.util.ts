/**
 * Whether this app may run chat for the signed-in member right now.
 *
 * - `none`: signed out.
 * - `pending`: signed in, but the tenant's feature set is not known yet. Matrix is not started,
 *   and the chat part of the badge is not ready (a 0 here would only mean «not known yet»).
 * - `off`: the tenant switched the `chat` feature off. Matrix is not started (or is stopped), no
 *   Matrix pusher is registered, and the chat part of the badge is a real 0.
 * - `blocked`: chat maintenance (1.107) blocks chat for this person.
 * - `open`: chat runs.
 *
 * Before this gate knew `off`, switching chat off only hid its menus and pages: the app still
 * logged in to Matrix, registered chat pushers and counted unread chat in the icon badge.
 */
export type ChatGate = 'none' | 'pending' | 'off' | 'blocked' | 'open';

/** The block id of chat in the feature catalogue. */
export const CHAT_FEATURE_ID = 'chat';

export interface ChatGateInput {
  signedIn: boolean;
  /** The tenant's effective feature set has loaded (FeatureStore.settled). */
  featuresSettled: boolean;
  /** The `chat` feature is on for this tenant. Read only once featuresSettled is true. */
  chatEnabled: boolean;
  /** Chat maintenance blocks chat for this person. */
  blocked: boolean;
}

export function chatGateOf(input: ChatGateInput): ChatGate {
  if (!input.signedIn) return 'none';
  if (!input.featuresSettled) return 'pending';
  if (!input.chatEnabled) return 'off';
  return input.blocked ? 'blocked' : 'open';
}

/**
 * Whether the chat part of the badge is the real count. An open chat only after a live /sync
 * (PREPARED also fires for the IndexedDB cache replay); a pending gate never; every other gate
 * is a true 0. So is chat that the member switched off in-app (spec 1.241 §9), whatever the gate:
 * chat itself keeps running then, only the badge does not count it.
 */
export function chatBadgePartReady(gate: ChatGate, syncState: string | null | undefined, isInAppOn: boolean): boolean {
  if (!isInAppOn) return true;
  if (gate === 'pending') return false;
  if (gate === 'open') return syncState === 'SYNCING';
  return true;
}

/** Whether chat is unavailable to the member, so that an incoming call push is ignored. */
export function isChatUnavailable(gate: ChatGate): boolean {
  return gate === 'blocked' || gate === 'off';
}
