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
 * So a tab whose listener is denied asks the OTHER tabs, over a BroadcastChannel, to restart their
 * Firestore network. In a secondary that is a no-op (the SDK ignores a secondary's own online state).
 * The requesting tab's slow re-attach (`DENIAL_SLOW_RETRY_MS`) then lands on the healed stream.
 *
 * A HIDDEN primary hands the stream over instead of reopening it (seen again 2026-12-13, bkg-app,
 * contracts list «Noch keine Verträge erfasst» for minutes although 7.70.0 carried this recovery):
 * a quick disable/enable reopened the stream in the hidden tab, whose throttled timers had let its
 * tokens go stale and which may not be able to attest at all while hidden — so the reopened stream
 * repeated the rejection. The SDK keeps a background primary as long as it renews its lease (every
 * 4 s), so the visible tab could never take over on its own. Disabling the network makes the SDK
 * re-check the lease at once: with another client online and in the foreground, the hidden tab gives
 * it up. Keeping the network off for {@link PRIMARY_HANDOVER_MS} lets the visible tab claim the lease
 * on its next refresh and open its OWN stream with its own fresh tokens; re-enabled afterwards, the
 * hidden tab stays secondary. With no foreground client to take over, the hidden tab simply
 * re-acquires the lease — the same outcome as the plain restart, only a few seconds later.
 *
 * Both sides are throttled: one denial incident kills ~20 listeners at once, and each of them
 * reports it.
 */

export const STREAM_RESTART_CHANNEL = 'okr-firestore-stream-restart';

/** Minimum spacing between two requests sent, and between two restarts run, per tab. */
export const STREAM_RESTART_THROTTLE_MS = 30_000;

/**
 * How long a hidden primary keeps its network off so a visible tab can take the primary lease: one
 * SDK lease refresh (CLIENT_METADATA_REFRESH_INTERVAL_MS = 4 s) in the visible tab, plus margin for
 * the hidden tab's throttled timers.
 */
export const PRIMARY_HANDOVER_MS = 8_000;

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
    restart: (context) => restartFirestoreStreams(firestore, context),
  });
}

/**
 * Ask the other tabs to restart their Firestore streams. A no-op where the channel was never
 * joined (memory cache, SSR, no BroadcastChannel) and within the throttle window.
 */
export function requestFirestoreStreamRestartInOtherTabs(context: string): void {
  coordinator?.request(context);
}

/** What {@link restartStreams} needs — fakes in tests. */
export interface StreamRestartDeps {
  attest: () => Promise<string>;
  disableNetwork: () => Promise<void>;
  enableNetwork: () => Promise<void>;
  isHidden: () => boolean;
  sleep: (ms: number) => Promise<void>;
}

/**
 * Restart this tab's Firestore streams on another tab's request.
 *
 * Visible: attest anew, then reopen the streams — the forced attestation matters in the primary, a
 * stream reopened with the cached token would only repeat the rejection.
 * Hidden: hand the primary lease to a visible tab (see the file comment) — a hidden tab is the one
 * least able to mint a token the backend accepts.
 *
 * `enableNetwork` sits in a `finally` so a failed disable can never leave the tab offline.
 *
 * @return what was done, for the log line
 */
export async function restartStreams(deps: StreamRestartDeps): Promise<string> {
  if (deps.isHidden()) {
    try {
      await deps.disableNetwork();
      await deps.sleep(PRIMARY_HANDOVER_MS);
    } finally {
      await deps.enableNetwork();
    }
    return 'hidden tab handed the stream to a visible tab';
  }
  const outcome = await deps.attest();
  try {
    await deps.disableNetwork();
  } finally {
    await deps.enableNetwork();
  }
  return `App Check ${outcome}, Firestore streams restarted`;
}

async function restartFirestoreStreams(firestore: Firestore, context: string): Promise<void> {
  const done = await restartStreams({
    attest: () => attestAppCheck(undefined, true),
    disableNetwork: () => disableNetwork(firestore),
    enableNetwork: () => enableNetwork(firestore),
    isHidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  console.debug(`FirestoreTabRecovery: another tab's listener was denied (${context}); ${done}.`);
}
