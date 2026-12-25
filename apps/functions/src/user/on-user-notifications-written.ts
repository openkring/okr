// apps/functions/src/user/on-user-notifications-written.ts
//
// onUserNotificationsWritten (spec 1.241 §7, §9): keeps `notifications` and the two old delivery fields
// in step while old app versions are in use, and moves the badge parts of a source whose in-app switch
// changed. The rules are in `notification-bridge.logic.ts`.
//
// `users/{uid}` fires on every user write, so the trigger exits unless one of the three fields changed.
// Its own write triggers it once more: that event needs no bridge write (no loop, see the logic file) and
// recomputes the badge only for a switch the bridge itself moved. The ledger is a subcollection doc and
// does not trigger it.

import { logger } from 'firebase-functions/v2';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { FieldPath, getFirestore } from 'firebase-admin/firestore';
import { isInAppOn, type NotificationPrefs } from '@okr/shared-util-core';

import { setBadgePart } from '../badge/ledger';
import { setBadgePartForPerson } from '../badge/person-part';
import { countOpenInvitations } from '../calendar/invitation-count';
import { countOpenTasks } from '../task/open-task-count';
import { bridgeNotifications, changedSwitches } from './notification-bridge.logic';

const FN = 'onUserNotificationsWritten';
const REGION = 'europe-west6';

type UserData = Record<string, unknown>;

function prefsOf(user: UserData): NotificationPrefs {
  return { notifications: user['notifications'], newsDelivery: user['newsDelivery'], invoiceDelivery: user['invoiceDelivery'] };
}

/** A different order of a list counts as a change here; the bridge and the switches then find none. */
function prefsKey(prefs: NotificationPrefs): string {
  return JSON.stringify([prefs.notifications ?? null, prefs.newsDelivery ?? null, prefs.invoiceDelivery ?? null]);
}

/** Decides on the current doc, not on the event's: the member may have saved again meanwhile. */
async function bridge(uid: string, before: NotificationPrefs, after: NotificationPrefs): Promise<void> {
  if (!bridgeNotifications(before, after)) return; // most writes: nothing to do, no transaction
  const db = getFirestore();
  const ref = db.doc(`users/${uid}`);
  await db.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data();
    if (!current) return;
    const patch = bridgeNotifications(before, prefsOf(current), after);
    if (!patch) return;
    const { notifications, ...oldFields } = patch;
    // one path per source, so a choice this event knows nothing about is never overwritten
    const [first, ...rest] = [
      ...Object.entries(notifications ?? {}).map(([source, channels]) => ({ path: new FieldPath('notifications', source), channels })),
      ...Object.entries(oldFields).map(([field, channels]) => ({ path: new FieldPath(field), channels })),
    ];
    tx.update(ref, first.path, first.channels, ...rest.flatMap(({ path, channels }) => [path, channels]));
  });
}

/**
 * Chat may be on again by now, and the open app has written its count: only the current doc decides.
 * Unread support and Notfall messages still count (§9), but only the app knows how many: it corrects
 * the 0 at once when open, else on its next start. New ones are counted by the gateway.
 */
async function clearChatBadge(uid: string): Promise<void> {
  const current = (await getFirestore().doc(`users/${uid}`).get()).data();
  if (current && !isInAppOn(prefsOf(current), 'chat')) await setBadgePart(uid, 'chat', 0);
}

/** One failed step must not cost the others; there is no retry. */
async function attempt(step: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (err) {
    logger.warn(`${FN}: ${step} failed:`, err);
  }
}

export const onUserNotificationsWritten = onDocumentWritten({ document: 'users/{uid}', region: REGION }, async (event) => {
  const userBefore = event.data?.before?.data();
  const userAfter = event.data?.after?.data();
  if (!userBefore || !userAfter) return;
  const before = prefsOf(userBefore);
  const after = prefsOf(userAfter);
  if (prefsKey(before) === prefsKey(after)) return;
  const uid = event.params.uid;

  await attempt('bridge', () => bridge(uid, before, after));

  const switched = changedSwitches(before, after);
  const personKey = typeof userAfter['personKey'] === 'string' ? userAfter['personKey'] : '';
  const tenants: unknown = userAfter['tenants'];
  const firstTenant: unknown = Array.isArray(tenants) ? tenants[0] : undefined;
  const tenantId = typeof firstTenant === 'string' ? firstTenant : '';
  if (switched.tasks) {
    await attempt('tasks badge', () => setBadgePartForPerson(personKey, tenantId, 'tasks', () => countOpenTasks(tenantId, personKey), FN));
  }
  if (switched.invitations) {
    await attempt('invitations badge', () => setBadgePartForPerson(personKey, tenantId, 'invitations', () => countOpenInvitations(personKey, tenantId), FN));
  }
  if (switched.chatOff) await attempt('chat badge', () => clearChatBadge(uid));
});
