import { staticSuite } from 'vest';

import { NotificationSettings } from '@okr/shared-models';
import { notificationSettingsValidations } from '@okr/shared-util-core';

/** Spec 1.241 — the «Benachrichtigungen» accordion of the profile; all errors are filed under `notifications`. */
export const profileNotificationsValidations = staticSuite((settings: NotificationSettings) => {
  notificationSettingsValidations('notifications', settings);
});
