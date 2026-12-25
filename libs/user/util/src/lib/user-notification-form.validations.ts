import { staticSuite } from 'vest';

import { notificationSettingsValidations } from '@okr/shared-util-core';

import { UserNotificationFormModel } from './user-notification-form.model';

export const userNotificationFormValidations = staticSuite((model: UserNotificationFormModel) => {
  notificationSettingsValidations('notifications', model.notifications);
});
