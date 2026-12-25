import { describe, expect, it } from 'vitest';

import { defaultNotifications, DeliveryChannel } from '@okr/shared-models';

import { profileNotificationsValidations } from './profile-notifications.validations';

describe('profileNotificationsValidations', () => {
  it('accepts the default', () => expect(profileNotificationsValidations(defaultNotifications()).isValid()).toBe(true));
  it('accepts a source that is switched off', () =>
    expect(profileNotificationsValidations({ ...defaultNotifications(), task: [] }).isValid()).toBe(true));
  it('reports an invoice without any channel under notifications', () =>
    expect(profileNotificationsValidations({ ...defaultNotifications(), invoice: [] }).getErrors('notifications')).toEqual(['notificationInvoiceRequired']));
  it('reports an in-app invoice while chat is not in-app', () =>
    expect(profileNotificationsValidations({ ...defaultNotifications(), invoice: [DeliveryChannel.Chat], chat: [] }).getErrors('notifications'))
      .toEqual(['notificationInvoiceNeedsChat']));
});
