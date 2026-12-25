// apps/functions/src/user/notification-bridge.logic.ts
//
// Pure rules of the bridge between the choice per source (`users/{uid}.notifications`) and the two old
// delivery fields, while old app versions are still in use (spec 1.241 §7). Removed with the old fields.
//
// ⚠️ Every patch leaves the pair it touches in agreement, and a write that leaves a pair in agreement
// never asks for a patch. That is why the trigger cannot loop on its own write.

import { DeliveryChannel, type NotificationSettings, type NotificationSource } from '@okr/shared-models';
import { isInAppOn, legacyNotifications, type NotificationPrefs, storedChannels, toDeliveryChannels } from '@okr/shared-util-core';

export interface BridgePatch {
  /** Only the sources to change, never the whole map. */
  notifications?: NotificationSettings;
  newsDelivery?: DeliveryChannel[];
  invoiceDelivery?: DeliveryChannel[];
}

/** Each old field and the source it stands for. */
const PAIRS = [
  { field: 'newsDelivery', source: 'news' },
  { field: 'invoiceDelivery', source: 'invoice' },
] as const;

/** The sources that took their value from `newsDelivery` besides `news`; of `chat` only the email part. */
const NEWS_DEPENDENTS = ['invitation', 'event', 'journal', 'fileTransfer', 'chat'] as const satisfies readonly NotificationSource[];

/** Same channels in any order; a missing list equals only a missing one. */
function same(a: DeliveryChannel[] | undefined, b: DeliveryChannel[] | undefined): boolean {
  if (!a || !b) return a === b;
  return a.length === b.length && a.every((channel) => b.includes(channel));
}

function isPlainObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * What to write so that old and new fields agree; undefined = nothing.
 *
 * @param before  the doc before the write
 * @param current the doc as it is now: the values are taken from it, so a late event never writes a stale one
 * @param after   the doc right after the write, when it may have moved on since. It decides which side
 *                that write changed. Judged by `current` instead, the event of the bridge's own copy
 *                would take a choice made meanwhile for an old app's change and undo it.
 */
export function bridgeNotifications(before: NotificationPrefs, current: NotificationPrefs, after: NotificationPrefs = current): BridgePatch | undefined {
  // without the map the reader falls back to the old fields, there is nothing to keep in step
  if (!isPlainObject(current.notifications)) return undefined;

  const patch: BridgePatch = {};
  const sources: NotificationSettings = {};
  for (const { field, source } of PAIRS) {
    const written = toDeliveryChannels(after[field]);
    const chosen = storedChannels(after, source);
    if (same(written, chosen)) continue; // this write left the two in agreement
    const oldValue = toDeliveryChannels(current[field]);
    const newValue = storedChannels(current, source);

    if (!same(toDeliveryChannels(before[field]), written)) {
      // only an old app version writes the old field alone
      if (!same(oldValue, newValue)) sources[source] = oldValue;
      if (field === 'newsDelivery') Object.assign(sources, followingDependents(before, current));
    } else if (chosen?.length && !same(storedChannels(before, source), chosen) && newValue?.length && !same(newValue, oldValue)) {
      // an empty choice stays here only: the old form cannot save an empty list
      patch[field] = newValue;
      if (field === 'newsDelivery') Object.assign(sources, unstoredDependents(current));
    }
  }
  if (Object.keys(sources).length > 0) patch.notifications = sources;
  return Object.keys(patch).length > 0 ? patch : undefined;
}

/** The dependents still at what the previous `newsDelivery` gave, moved to what the current one gives. */
function followingDependents(before: NotificationPrefs, current: NotificationPrefs): NotificationSettings {
  const previous = legacyNotifications(before);
  const next = legacyNotifications(current);
  const following: NotificationSettings = {};
  for (const source of NEWS_DEPENDENTS) {
    const stored = storedChannels(current, source);
    if (!stored) continue; // the reader follows the old field by itself
    let value = next[source];
    if (source === 'chat') {
      const hasEmail = (channels: DeliveryChannel[]) => channels.includes(DeliveryChannel.Email);
      if (hasEmail(stored) !== hasEmail(previous.chat)) continue;
      const inApp = stored.filter((channel) => channel !== DeliveryChannel.Email);
      value = hasEmail(next.chat) ? [DeliveryChannel.Email, ...inApp] : inApp;
    } else if (!same(stored, previous[source])) continue;
    if (!same(stored, value)) following[source] = value;
  }
  return following;
}

/**
 * The dependents without a stored value, at their present value. The first choice on a doc without the
 * map stores that one source only; the others still read the old field, so changing it for `news` would
 * change them too.
 */
function unstoredDependents(current: NotificationPrefs): NotificationSettings {
  const present = legacyNotifications(current);
  const pinned: NotificationSettings = {};
  for (const source of NEWS_DEPENDENTS) if (!storedChannels(current, source)) pinned[source] = present[source];
  return pinned;
}

/**
 * Which badge parts a write moved, read through the shared reader, so an old field on a doc without the
 * map counts too. Chat only when switched off: the server does not know the unread count, the open app
 * writes it when chat is switched on again.
 */
export function changedSwitches(before: NotificationPrefs, after: NotificationPrefs): { tasks: boolean; invitations: boolean; chatOff: boolean } {
  return {
    tasks: isInAppOn(before, 'task') !== isInAppOn(after, 'task'),
    invitations: isInAppOn(before, 'invitation') !== isInAppOn(after, 'invitation'),
    chatOff: isInAppOn(before, 'chat') && !isInAppOn(after, 'chat'),
  };
}
