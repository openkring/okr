import { NotificationSettings } from '@okr/shared-models';

/** How the user is notified, per source (spec 1.241): the full map, an empty list means off. */
export type UserNotificationFormModel = {
  notifications: NotificationSettings;
};
