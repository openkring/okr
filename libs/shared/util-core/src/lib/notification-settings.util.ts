import { DeliveryChannel, NOTIFICATION_CHANNELS, NOTIFICATION_SOURCES, NotificationSettings, NotificationSource } from '@okr/shared-models';

import { toDeliveryChannels } from './delivery-channel.util';

/** Raw Firestore data; every field may be missing or malformed. */
export interface NotificationPrefs {
  notifications?: unknown;
  newsDelivery?: unknown;
  invoiceDelivery?: unknown;
}

type AllNotifications = Record<NotificationSource, DeliveryChannel[]>;

/** The offered channels of `source` that `values` holds, in canonical order. */
function offered(source: NotificationSource, values: readonly unknown[]): DeliveryChannel[] {
  return NOTIFICATION_CHANNELS[source].filter((channel) => values.includes(channel));
}

/** The old `newsDelivery` / `invoiceDelivery` fields as settings per source (spec 1.241 §6). */
export function legacyNotifications(doc: NotificationPrefs): AllNotifications {
  const news = toDeliveryChannels(doc.newsDelivery);
  const electronic = news.filter((channel) => channel !== DeliveryChannel.Post);
  const settings = {} as AllNotifications;
  for (const source of NOTIFICATION_SOURCES) settings[source] = offered(source, [DeliveryChannel.Chat]);
  settings.invoice = toDeliveryChannels(doc.invoiceDelivery);
  settings.news = news;
  for (const source of ['invitation', 'event', 'journal', 'fileTransfer'] as const) settings[source] = [...electronic];
  // chat pushes ignore `newsDelivery` today, so in-app stays on for everyone
  settings.chat = offered('chat', [...electronic, DeliveryChannel.Chat]);
  return settings;
}

/** The stored value limited to the offered channels, undefined when there is none. No invoice rule. */
export function storedChannels(doc: NotificationPrefs, source: NotificationSource): DeliveryChannel[] | undefined {
  const stored = (doc.notifications as Partial<Record<NotificationSource, unknown>> | null | undefined)?.[source];
  return Array.isArray(stored) ? offered(source, stored) : undefined;
}

/**
 * The only reader of a member's choice. An empty result means off.
 * `toDeliveryChannels` must not touch the new field: it would turn `[]` into the default.
 */
export function notificationChannels(doc: NotificationPrefs, source: NotificationSource): DeliveryChannel[] {
  const channels = storedChannels(doc, source) ?? legacyNotifications(doc)[source];
  return source === 'invoice' ? invoiceChannels(doc, channels) : channels;
}

/** An invoice must never arrive without a signal: not off, and in-app alone only while chat is in-app. */
function invoiceChannels(doc: NotificationPrefs, channels: DeliveryChannel[]): DeliveryChannel[] {
  const inAppOnly = channels.length === 1 && channels[0] === DeliveryChannel.Chat;
  if (channels.length === 0 || (inAppOnly && !isInAppOn(doc, 'chat'))) {
    return offered('invoice', [DeliveryChannel.Email, DeliveryChannel.Chat]);
  }
  return channels;
}

export function isInAppOn(doc: NotificationPrefs, source: NotificationSource): boolean {
  return notificationChannels(doc, source).includes(DeliveryChannel.Chat);
}

/** The effective value of every source. */
export function notificationSettingsOf(doc: NotificationPrefs): AllNotifications {
  const settings = {} as AllNotifications;
  for (const source of NOTIFICATION_SOURCES) settings[source] = notificationChannels(doc, source);
  return settings;
}

/**
 * The baseline for saving a form seeded with `notificationSettingsOf(doc)`: the same map, without an `invoice`
 * that the reader had to repair. notificationDiff then writes the shown invoice with the next change. Otherwise
 * switching on chat in-app would make the stored in-app-only invoice valid again, unlike what the form shows.
 */
export function savedNotificationsOf(doc: NotificationPrefs): NotificationSettings {
  const settings: NotificationSettings = notificationSettingsOf(doc);
  const unrepaired = storedChannels(doc, 'invoice') ?? legacyNotifications(doc).invoice;
  if (unrepaired.join() !== settings.invoice?.join()) delete settings.invoice;
  return settings;
}

/** Sources whose value differs, order-insensitive; the values are those of `after`. */
export function notificationDiff(before: NotificationSettings, after: NotificationSettings): NotificationSettings {
  const diff: NotificationSettings = {};
  for (const source of NOTIFICATION_SOURCES) {
    const next = after[source];
    if (!next) continue;
    const previous = before[source];
    const channels = offered(source, next);
    if (!previous || offered(source, previous).join() !== channels.join()) diff[source] = channels;
  }
  return diff;
}

/**
 * The baseline for saving `edited`, undefined when it still equals what a form seeded from `doc` shows: then nothing
 * may be written, not even an `invoice` that the reader had to repair (see savedNotificationsOf).
 */
export function changedNotificationsBaseline(doc: NotificationPrefs, edited: NotificationSettings): NotificationSettings | undefined {
  const isChanged = Object.keys(notificationDiff(notificationSettingsOf(doc), edited)).length > 0;
  return isChanged ? savedNotificationsOf(doc) : undefined;
}

/**
 * A copy with one channel of one source switched. The list may end up empty (off), for `invoice` too:
 * otherwise its only channel could never be swapped, and notificationSettingsValidations reports it.
 */
export function withNotificationChannel(
  settings: NotificationSettings, source: NotificationSource, channel: DeliveryChannel, isOn: boolean,
): NotificationSettings {
  const others = (settings[source] ?? []).filter((entry) => entry !== channel);
  return { ...settings, [source]: offered(source, isOn ? [...others, channel] : others) };
}

/** Block id per source; a source without an entry is always shown. */
export const NOTIFICATION_SOURCE_BLOCKS: Partial<Record<NotificationSource, string>> = {
  journal: 'journal',
  chat: 'chat',
  membership: 'chat',
  fileTransfer: 'file-transfer',
  task: 'task',
  call: 'video',
  trip: 'trip',
  marketplace: 'marketplace',
  uhu: 'uhu',
};

/** The sources to show for a tenant. A hidden source keeps its stored value. */
export function visibleNotificationSources(isEnabled: (blockId: string) => boolean): NotificationSource[] {
  return NOTIFICATION_SOURCES.filter((source) => {
    const block = NOTIFICATION_SOURCE_BLOCKS[source];
    return !block || isEnabled(block);
  });
}

/**
 * The shown sources, plus `chat` while invoices come in-app and chat does not: the error
 * `notificationInvoiceNeedsChat` points to that row, which a tenant without the chat block does not see.
 */
export function withChatForInvoice(sources: readonly NotificationSource[], settings: NotificationSettings): NotificationSource[] {
  const needsChat = !!settings.invoice?.includes(DeliveryChannel.Chat) && !settings.chat?.includes(DeliveryChannel.Chat);
  return NOTIFICATION_SOURCES.filter((source) => sources.includes(source) || (needsChat && source === 'chat'));
}
