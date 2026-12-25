import { DeliveryChannel } from './enums/delivery-type.enum';

/** What a member can be told about, in the order of the settings table (spec 1.241 §3). */
export type NotificationSource =
  | 'invoice' | 'news' | 'invitation' | 'event' | 'journal' | 'chat' | 'fileTransfer' | 'task'
  | 'call' | 'membership' | 'trip' | 'marketplace' | 'uhu' | 'address';

/** The member's choice per source. An empty array means off; a missing source was never chosen. */
export type NotificationSettings = Partial<Record<NotificationSource, DeliveryChannel[]>>;

const ALL: readonly DeliveryChannel[] = [DeliveryChannel.Post, DeliveryChannel.Email, DeliveryChannel.Chat];
const ELECTRONIC: readonly DeliveryChannel[] = [DeliveryChannel.Email, DeliveryChannel.Chat];
const IN_APP: readonly DeliveryChannel[] = [DeliveryChannel.Chat];

/** The channels offered per source — only where a delivery path exists. Order: post, email, chat. */
export const NOTIFICATION_CHANNELS: Readonly<Record<NotificationSource, readonly DeliveryChannel[]>> = {
  invoice: ALL,
  news: ALL,
  invitation: ELECTRONIC,
  event: ELECTRONIC,
  journal: ELECTRONIC,
  chat: ELECTRONIC,
  fileTransfer: ELECTRONIC,
  task: IN_APP,
  call: IN_APP,
  membership: IN_APP,
  trip: IN_APP,
  marketplace: IN_APP,
  uhu: IN_APP,
  address: IN_APP,
};

/** All sources in table order. */
export const NOTIFICATION_SOURCES = Object.keys(NOTIFICATION_CHANNELS) as readonly NotificationSource[];

/** In-app and email wherever offered, post nowhere. Fresh arrays, so no two documents share one. */
export function defaultNotifications(): NotificationSettings {
  const settings: NotificationSettings = {};
  for (const source of NOTIFICATION_SOURCES) {
    settings[source] = NOTIFICATION_CHANNELS[source].filter((channel) => channel !== DeliveryChannel.Post);
  }
  return settings;
}
