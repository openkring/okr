import { DeliveryChannel, NotificationSource } from '@okr/shared-models';
import { notificationChannels, NotificationPrefs } from '@okr/shared-util-core';

/**
 * The channels of one recipient for `source` (spec 1.241 §8): the user's settings, or the tenant's
 * `app-config` when there is no account. `[]` means the recipient switched the source off. Both may
 * still hold only the old fields; the shared reader maps them.
 */
export function channelsFrom(user: NotificationPrefs | undefined, config: NotificationPrefs | undefined, source: NotificationSource): DeliveryChannel[] {
  return notificationChannels(user ?? config ?? {}, source);
}
