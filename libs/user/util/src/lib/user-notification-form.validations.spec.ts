import { defaultNotifications, DeliveryChannel } from '@okr/shared-models';
import { describe, expect, it } from 'vitest';

import { userNotificationFormValidations } from './user-notification-form.validations';

describe('userNotificationFormValidations', () => {
  it('accepts a source that is off, but not the invoice', () => {
    const notifications = defaultNotifications();
    expect(userNotificationFormValidations({ notifications: { ...notifications, news: [] } }).isValid()).toBe(true);
    expect(userNotificationFormValidations({ notifications: { ...notifications, invoice: [] } }).getErrors('notifications')).toHaveLength(1);
  });

  it('refuses an invoice in-app alone while chat is not in-app', () => {
    const notifications = { ...defaultNotifications(), invoice: [DeliveryChannel.Chat], chat: [] };
    expect(userNotificationFormValidations({ notifications }).hasErrors('notifications')).toBe(true);
  });
});
