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
 *                would take a choice made meanwhile for an old app's change and undo it. A value that
 *                differs between `after` and `current` was written later and is left alone, its own
 *                event takes care of it; of `chat` only the email part is compared. A value set back
 *                meanwhile to exactly what it was in `after` looks untouched, so a late or repeated
 *                event can still move it.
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
      if (!same(newValue, chosen)) continue; // written since the event
      if (!same(oldValue, newValue)) sources[source] = oldValue;
      // Only while `news` has not moved: after that the current old field may be a copy of a newer choice
      // for `news`, which says nothing about the dependents. The price: of two old-app saves handled in
      // reverse order, the dependents may miss the last one and keep an earlier value.
      if (field === 'newsDelivery') Object.assign(sources, followingDependents(before, current, after));
    } else if (chosen?.length && !same(storedChannels(before, source), chosen) && newValue?.length && same(oldValue, written) && !same(newValue, oldValue)) {
      // an empty choice stays here only: the old form cannot save an empty list
      patch[field] = newValue;
      if (field === 'newsDelivery') Object.assign(sources, unstoredDependents(current));
    }
  }
  if (Object.keys(sources).length > 0) patch.notifications = sources;
  return Object.keys(patch).length > 0 ? patch : undefined;
}

const hasEmail = (channels: DeliveryChannel[]): boolean => channels.includes(DeliveryChannel.Email);

/**
 * The dependents still at what the previous `newsDelivery` gave, and not changed since the event, moved
 * to what the current one gives.
 */
function followingDependents(before: NotificationPrefs, current: NotificationPrefs, after: NotificationPrefs): NotificationSettings {
  const previous = legacyNotifications(before);
  const next = legacyNotifications(current);
  const following: NotificationSettings = {};
  for (const source of NEWS_DEPENDENTS) {
    const stored = storedChannels(current, source);
    if (!stored) continue; // the reader follows the old field by itself
    const atEvent = storedChannels(after, source);
    if (!atEvent) continue; // chosen for the first time since the event
    let value = next[source];
    if (source === 'chat') {
      if (hasEmail(stored) !== hasEmail(previous.chat) || hasEmail(stored) !== hasEmail(atEvent)) continue;
      const inApp = stored.filter((channel) => channel !== DeliveryChannel.Email);
      value = hasEmail(next.chat) ? [DeliveryChannel.Email, ...inApp] : inApp;
    } else if (!same(stored, previous[source]) || !same(stored, atEvent)) continue;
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
