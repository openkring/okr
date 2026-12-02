import { disableNetwork, enableNetwork, type Firestore } from 'firebase/firestore';

import { attestAppCheck } from './app-check';

/**
 * Cross-tab recovery for listeners denied because ANOTHER tab's Firestore stream is stale.
 *
 * With `persistentMultipleTabManager` only the PRIMARY tab talks to the backend: every other tab's
 * listeners are forwarded to it through localStorage and ride on the primary's Listen stream. The
 * SDK attaches the App Check (and auth) token when that stream OPENS, so a stream opened with a
 * token the backend no longer accepts rejects every target added to it later — while the targets
 * it already serves stay `current`.
 *
 * Seen live on 2026-12-02 (scs-app, Chrome): a scs tab had sat hidden for a while and was still
 * primary. A new tab (opened by following a link to /billing) had every listener denied — its own
 * `users/{uid}` included, so the boot ended on the «Die App konnte nicht vollständig starten»
 * panel — and stayed denied for minutes. The new tab's own recovery
 * (`FirestoreService.recoverFromTokenDenial`) forced fresh App Check tokens, which was useless: a
 * new token restarts streams only in the tab that minted it, and this tab has no stream. The same
 * reads over REST with the very same ID and App Check tokens returned 200. A hidden tab never runs
 * the wake watchdog either (it only acts when visible), so nothing ever told the primary.
 *
 * So a tab whose listener is denied asks the OTHER tabs, over a BroadcastChannel, to attest anew
 * and restart their Firestore network. In the primary that reopens the stream with fresh tokens;
 * in a secondary it is a no-op (the SDK ignores a secondary's own online state). The requesting
 * tab's slow re-attach (`DENIAL_SLOW_RETRY_MS`) then lands on the healed stream.
 *
 * Both sides are throttled: one denial incident kills ~20 listeners at once, and each of them
 * reports it.
 */

export const STREAM_RESTART_CHANNEL = 'okr-firestore-stream-restart';

/** Minimum spacing between two requests sent, and between two restarts run, per tab. */
export const STREAM_RESTART_THROTTLE_MS = 30_000;

const RESTART_MESSAGE_TYPE = 'restart-streams';

export interface StreamRestartMessage {
  type: typeof RESTART_MESSAGE_TYPE;
  /** The call site whose listener was denied, for the log line in the restarting tab. */
  context: string;
}

/** The slice of BroadcastChannel the coordinator uses — a fake in tests. */
export interface StreamRestartChannel {
  postMessage(message: StreamRestartMessage): void;
  onmessage: ((event: MessageEvent) => void) | null;
}

export interface StreamRestartCoordinator {
  /** Ask every other tab to restart its Firestore streams. False when throttled. */
  request(context: string): boolean;
}

export function isStreamRestartMessage(data: unknown): data is StreamRestartMessage {
  return !!data && typeof data === 'object'
    && (data as { type?: unknown }).type === RESTART_MESSAGE_TYPE
    && typeof (data as { context?: unknown }).context === 'string';
}

/**
 * Wires one tab's end of the channel: `request()` sends, incoming messages run `restart`.
 * A restart that is still running, or ran within the throttle window, swallows the message.
 */
export function createStreamRestartCoordinator(deps: {
  channel: StreamRestartChannel;
  restart: (context: string) => Promise<void>;
  now?: () => number;
  throttleMs?: number;
}): StreamRestartCoordinator {
  const now = deps.now ?? Date.now;
  const throttleMs = deps.throttleMs ?? STREAM_RESTART_THROTTLE_MS;
  let lastRequestAt = Number.NEGATIVE_INFINITY;
  let lastRestartAt = Number.NEGATIVE_INFINITY;
  let restarting = false;

  deps.channel.onmessage = (event: MessageEvent) => {
    if (!isStreamRestartMessage(event.data)) return;
    if (restarting || now() - lastRestartAt < throttleMs) return;
    restarting = true;
    lastRestartAt = now();
    void deps.restart(event.data.context)
      .catch((err) => console.warn('FirestoreTabRecovery: stream restart failed', err))
      .finally(() => { restarting = false; });
  };

  return {
    request(context: string): boolean {
      if (now() - lastRequestAt < throttleMs) return false;
      lastRequestAt = now();
      deps.channel.postMessage({ type: RESTART_MESSAGE_TYPE, context });
      return true;
    },
  };
}

let coordinator: StreamRestartCoordinator | undefined;

/**
 * Join the channel. Called once from the FIRESTORE factory, and only for the multi-tab persistent
 * cache: with the memory cache every tab owns its own stream and its own recovery suffices.
 */
export function registerFirestoreTabRecovery(firestore: Firestore): void {
  if (coordinator || typeof BroadcastChannel === 'undefined') return;
  coordinator = createStreamRestartCoordinator({
    channel: new BroadcastChannel(STREAM_RESTART_CHANNEL),
    restart: (context) => restartStreams(firestore, context),
  });
}

/**
 * Ask the other tabs to restart their Firestore streams. A no-op where the channel was never
 * joined (memory cache, SSR, no BroadcastChannel) and within the throttle window.
 */
export function requestFirestoreStreamRestartInOtherTabs(context: string): void {
  coordinator?.request(context);
}

/**
 * Attest anew, then reopen the streams. The forced attestation matters in the primary: a stream
 * reopened with the cached token would only repeat the rejection. `enableNetwork` sits in a
 * `finally` so a failed disable can never leave the tab offline.
 */
async function restartStreams(firestore: Firestore, context: string): Promise<void> {
  const outcome = await attestAppCheck(undefined, true);
  try {
    await disableNetwork(firestore);
  } finally {
    await enableNetwork(firestore);
  }
  console.debug(`FirestoreTabRecovery: another tab's listener was denied (${context}); App Check ${outcome}, Firestore streams restarted.`);
}
