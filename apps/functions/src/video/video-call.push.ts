/**
 * The two pushes of an ad-hoc video call (spec 1.187 §6): the ring (high priority, tag
 * `call.<callId>`) and the missed-call notice (normal priority, same tag, no badge). The builders
 * are pure; the senders never throw — a push is an extra and must never fail the callable.
 */
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import {
  appNameFor, buildTokenMessage, collectTokens, pushToPersons, withAppName, type PushPayload,
} from '../srv/push';
import { readTargetBadges } from '../badge/device-sum';
import { addFailureCount, classifySendResults, failureCodesText } from '../srv/push-failures';

/** FCM allows 500 messages per `sendEach`. */
const SEND_CHUNK = 500;

const callUrl = (callId: string): string => `/call/${callId}`;
const callTag = (callId: string): string => `call.${callId}`;

/**
 * The `data` map of the ring push. `type: 'video-call'` is what the service worker already shows
 * with `requireInteraction` and what maps to the native `okr_call` channel. No badge field: a call
 * is not a pending item.
 */
export function ringPushData(input: { tenantId: string; appName: string; callerName: string; callId: string }): Record<string, string> {
  return {
    type: 'video-call',
    tenantId: input.tenantId,
    callId: input.callId,
    title: withAppName(input.appName, `📹 Video-Anruf von ${input.callerName}`),
    body: 'Eingehender Video-Anruf',
    url: callUrl(input.callId),
  };
}

/** Native delivery of the ring: high priority, collapsed per call so the missed notice replaces it. */
export function ringPushKind(callId: string): { priority: 'high'; tag: string } {
  return { priority: 'high', tag: callTag(callId) };
}

/** The missed-call notice. `channelId` becomes the tag (same as the ring); no badge field. */
export function missedPushPayload(input: { tenantId: string; callerName: string; callId: string }): PushPayload {
  return {
    source: 'call',
    type: 'video-call-missed',
    tenantId: input.tenantId,
    title: `Verpasster Video-Anruf von ${input.callerName}`,
    body: 'Du hast einen Video-Anruf verpasst.',
    url: callUrl(input.callId),
    channelId: callTag(input.callId),
  };
}

/**
 * Ring every device of the given persons' accounts in the tenant. Built by hand (not
 * `pushToPersons`) because the ring needs high priority and the extra `callId` field — the same
 * shape `sendCallNotification` uses. Never throws.
 */
export async function sendRingPush(personKeys: string[], tenantId: string, callerName: string, callId: string): Promise<void> {
  if (personKeys.length === 0) return;
  try {
    const entries = await collectTokens(personKeys, tenantId, 'call');
    if (entries.length === 0) return;
    const data = ringPushData({ tenantId, appName: await appNameFor(tenantId), callerName, callId });
    // The badge is the account's server ledger sum (unchanged by a call), left out while unknown.
    const badgeOf = await readTargetBadges(entries, 'videoCallRing');
    const messages = entries.map((entry) => buildTokenMessage(entry, data, badgeOf(entry), ringPushKind(callId)));

    let sent = 0;
    let failed = 0;
    const failureCodes: Record<string, number> = {};
    const deletions: Promise<unknown>[] = [];
    for (let start = 0; start < messages.length; start += SEND_CHUNK) {
      const chunk = entries.slice(start, start + SEND_CHUNK);
      let response;
      try {
        response = await getMessaging().sendEach(messages.slice(start, start + SEND_CHUNK));
      } catch (err) {
        logger.warn(`videoCallRing: sendEach failed for a chunk of ${chunk.length} devices:`, err);
        failed += chunk.length;
        addFailureCount(failureCodes, 'sendEach-rejected', chunk.length);
        continue;
      }
      sent += response.successCount;
      failed += response.failureCount;
      // Dead tokens (see `classifySendResults`) are dropped; the index maps back into the chunk.
      const { codes, prune } = classifySendResults(response.responses);
      for (const [code, count] of Object.entries(codes)) addFailureCount(failureCodes, code, count);
      for (const i of prune) {
        const { uid, docId } = chunk[i];
        deletions.push(
          getFirestore().collection('users').doc(uid).collection('fcmTokens').doc(docId).delete()
            .catch((err) => logger.warn('videoCallRing: failed to delete stale token:', err)),
        );
      }
    }
    await Promise.all(deletions);
    logger.info(`videoCallRing: pushed to ${entries.length} device(s), sent=${sent} failed=${failed} pruned=${deletions.length}${failureCodesText(failureCodes)}`, { callId });
  } catch (err) {
    logger.warn('videoCallRing: push failed', { callId, err });
  }
}

/** The missed-call notice to every given person (normal priority, no badge). Never throws. */
export async function sendMissedPush(personKeys: string[], tenantId: string, callerName: string, callId: string): Promise<void> {
  if (personKeys.length === 0) return;
  try {
    await pushToPersons(personKeys, missedPushPayload({ tenantId, callerName, callId }), 'videoCallMissed');
  } catch (err) {
    logger.warn('videoCallMissed: push failed', { callId, err });
  }
}
