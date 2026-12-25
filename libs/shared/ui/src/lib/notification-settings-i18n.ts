import { DeliveryChannel, NotificationSource } from '@okr/shared-models';

const PFX = '@shared/ui.notificationSettings.';

/** Texts of okr-notification-settings that belong to no single source. */
export const NOTIFICATION_SETTINGS_I18N_KEYS = {
  title: PFX + 'title',
  on: PFX + 'on',
  off: PFX + 'off',
} as const;

export const NOTIFICATION_CHANNEL_I18N_KEYS = {
  [DeliveryChannel.Chat]: PFX + 'channel.chat',
  [DeliveryChannel.Email]: PFX + 'channel.email',
  [DeliveryChannel.Post]: PFX + 'channel.post',
} satisfies Record<DeliveryChannel, string>;

/** Name of each source, for every screen that names one. */
export const NOTIFICATION_SOURCE_I18N_KEYS = {
  invoice: PFX + 'source.invoice.label',
  news: PFX + 'source.news.label',
  invitation: PFX + 'source.invitation.label',
  event: PFX + 'source.event.label',
  journal: PFX + 'source.journal.label',
  chat: PFX + 'source.chat.label',
  fileTransfer: PFX + 'source.fileTransfer.label',
  task: PFX + 'source.task.label',
  call: PFX + 'source.call.label',
  membership: PFX + 'source.membership.label',
  trip: PFX + 'source.trip.label',
  marketplace: PFX + 'source.marketplace.label',
  uhu: PFX + 'source.uhu.label',
  address: PFX + 'source.address.label',
} satisfies Record<NotificationSource, string>;

/** What each source covers. */
export const NOTIFICATION_EXPLANATION_I18N_KEYS = {
  invoice: PFX + 'source.invoice.explanation',
  news: PFX + 'source.news.explanation',
  invitation: PFX + 'source.invitation.explanation',
  event: PFX + 'source.event.explanation',
  journal: PFX + 'source.journal.explanation',
  chat: PFX + 'source.chat.explanation',
  fileTransfer: PFX + 'source.fileTransfer.explanation',
  task: PFX + 'source.task.explanation',
  call: PFX + 'source.call.explanation',
  membership: PFX + 'source.membership.explanation',
  trip: PFX + 'source.trip.explanation',
  marketplace: PFX + 'source.marketplace.explanation',
  uhu: PFX + 'source.uhu.explanation',
  address: PFX + 'source.address.explanation',
} satisfies Record<NotificationSource, string>;
