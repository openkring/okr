import { describe, expect, it } from 'vitest';

import { defaultNotifications, DeliveryChannel, NOTIFICATION_CHANNELS, NOTIFICATION_SOURCES } from '@okr/shared-models';

import { toDeliveryChannels } from './delivery-channel.util';
import {
  changedNotificationsBaseline, isInAppOn, legacyNotifications, NOTIFICATION_SOURCE_BLOCKS, notificationChannels, notificationDiff, notificationSettingsOf, savedNotificationsOf, storedChannels, visibleNotificationSources, withChatForInvoice, withNotificationChannel,
} from './notification-settings.util';

const [C, E, P] = [DeliveryChannel.Chat, DeliveryChannel.Email, DeliveryChannel.Post];
const sorted = (v: DeliveryChannel[]) => [...v].sort();

// against the table of spec 1.241 §3, not against the constants themselves
describe('the table of sources', () => {
  it('offers exactly the channels of the spec', () => {
    expect(NOTIFICATION_CHANNELS).toEqual({
      invoice: ['post', 'email', 'chat'],
      news: ['post', 'email', 'chat'],
      invitation: ['email', 'chat'],
      event: ['email', 'chat'],
      journal: ['email', 'chat'],
      chat: ['email', 'chat'],
      fileTransfer: ['email', 'chat'],
      task: ['chat'],
      call: ['chat'],
      membership: ['chat'],
      trip: ['chat'],
      marketplace: ['chat'],
      uhu: ['chat'],
      address: ['chat'],
    });
  });

  it('hides a source with its feature block', () => {
    expect(NOTIFICATION_SOURCE_BLOCKS).toEqual({
      journal: 'journal',
      chat: 'chat',
      membership: 'chat',
      fileTransfer: 'file-transfer',
      task: 'task',
      call: 'video',
      trip: 'trip',
      marketplace: 'marketplace',
      uhu: 'uhu',
    });
  });
});

describe('notificationChannels', () => {
  it('an empty array means off', () => expect(notificationChannels({ notifications: { invitation: [] } }, 'invitation')).toEqual([]));
  it('a missing source follows the old field, without post', () =>
    expect(notificationChannels({ notifications: { task: [] }, newsDelivery: ['email', 'post'] }, 'event')).toEqual([E]));
  it('an old number is mapped like toDeliveryChannels', () =>
    expect(notificationChannels({ newsDelivery: 0 }, 'news')).toEqual(toDeliveryChannels(0)));
  it('no field at all gives the default', () => {
    for (const s of NOTIFICATION_SOURCES) expect(sorted(notificationChannels({}, s))).toEqual(sorted(defaultNotifications()[s] ?? []));
  });
  it('drops unknown and not offered channels', () =>
    expect(notificationChannels({ notifications: { task: ['email', 'signal', 'chat'] } }, 'task')).toEqual([C]));
  it('only unknown channels means off', () => expect(notificationChannels({ notifications: { news: ['signal'] } }, 'news')).toEqual([]));
  it('returns the canonical order', () =>
    expect(notificationChannels({ notifications: { news: ['chat', 'post', 'email', 'chat'] } }, 'news')).toEqual([P, E, C]));
  it.each([null, 'x', 7, []])('notifications = %j falls back to the old fields', (notifications) =>
    expect(notificationChannels({ notifications, newsDelivery: ['email'] }, 'news')).toEqual([E]));
  it('one malformed source falls back alone', () => {
    const doc = { notifications: { news: 'email', task: [] }, newsDelivery: ['email'] };
    expect(notificationChannels(doc, 'news')).toEqual([E]);
    expect(notificationChannels(doc, 'task')).toEqual([]);
  });
});

describe('invoice', () => {
  it('is never empty', () => expect(sorted(notificationChannels({ notifications: { invoice: [] } }, 'invoice'))).toEqual(sorted([C, E])));
  it('in-app alone gets email while chat is off', () => {
    expect(sorted(notificationChannels({ notifications: { invoice: ['chat'], chat: ['email'] } }, 'invoice'))).toEqual(sorted([C, E]));
    expect(notificationChannels({ notifications: { invoice: ['chat'], chat: ['chat'] } }, 'invoice')).toEqual([C]);
  });
});

describe('storedChannels', () => {
  it('is undefined without a stored array', () => {
    expect(storedChannels({ newsDelivery: ['email'] }, 'news')).toBeUndefined();
    expect(storedChannels({ notifications: { news: 'email' } }, 'news')).toBeUndefined();
  });
  it('knows no invoice rule', () => expect(storedChannels({ notifications: { invoice: [] } }, 'invoice')).toEqual([]));
});

describe('isInAppOn', () => {
  it('follows the channels', () => {
    expect(isInAppOn({}, 'task')).toBe(true);
    expect(isInAppOn({ notifications: { task: [] } }, 'task')).toBe(false);
  });
});

describe('notificationSettingsOf', () => {
  it('holds every source', () => expect(Object.keys(notificationSettingsOf({}))).toEqual([...NOTIFICATION_SOURCES]));
});

describe('legacyNotifications', () => {
  it('chat keeps in-app on for an email-only account', () => {
    const l = legacyNotifications({ newsDelivery: ['email'] });
    expect(sorted(l.chat)).toEqual(sorted([C, E]));
    expect(l.invitation).toEqual([E]);
    expect(l.task).toEqual([C]);
  });
  it('chat has no email for an in-app-only account', () => expect(legacyNotifications({ newsDelivery: ['chat'] }).chat).toEqual([C]));
  it('an old empty list is the default', () => expect(legacyNotifications({ newsDelivery: [] }).news).toEqual(toDeliveryChannels([])));
  it('takes invoice from the old invoice field', () => expect(legacyNotifications({ invoiceDelivery: ['post'] }).invoice).toEqual([P]));
});

describe('notificationDiff', () => {
  it('ignores the order', () =>
    expect(notificationDiff({ news: [E, C], task: [C] }, { news: [C, E], task: [] })).toEqual({ task: [] }));
  it('returns the new value in canonical order', () =>
    expect(notificationDiff({}, { news: [C, P] })).toEqual({ news: [P, C] }));
});

describe('savedNotificationsOf', () => {
  const tickChat = (doc: Parameters<typeof notificationSettingsOf>[0]) => withNotificationChannel(notificationSettingsOf(doc), 'chat', C, true);

  it('writes a repaired invoice together with the next change', () => {
    const doc = { notifications: { invoice: [C], chat: [E] } };
    expect(notificationDiff(savedNotificationsOf(doc), tickChat(doc))).toEqual({ chat: [E, C], invoice: [E, C] });
  });
  it('also when the invoice still comes from the old field', () => {
    const doc = { notifications: { chat: [E] }, invoiceDelivery: ['chat'] };
    expect(notificationDiff(savedNotificationsOf(doc), tickChat(doc))).toEqual({ chat: [E, C], invoice: [E, C] });
  });
  it('is the shown map for an ordinary document', () => {
    const doc = { notifications: { invoice: [C, P], chat: [C], news: [] } };
    expect(savedNotificationsOf(doc)).toEqual(notificationSettingsOf(doc));
  });
  it('is the shown map for a document without the new field', () => {
    for (const doc of [{}, { newsDelivery: ['email'], invoiceDelivery: ['chat'] }, { invoiceDelivery: [] }]) {
      expect(savedNotificationsOf(doc)).toEqual(notificationSettingsOf(doc));
    }
  });
});

describe('changedNotificationsBaseline', () => {
  it('is undefined while the edit equals the shown settings, also with a repaired invoice', () => {
    for (const doc of [{}, { newsDelivery: ['email'] }, { notifications: { invoice: [], chat: [C] } }]) {
      expect(changedNotificationsBaseline(doc, notificationSettingsOf(doc))).toBeUndefined();
    }
  });
  it('ignores the order of the channels', () =>
    expect(changedNotificationsBaseline({ notifications: { event: [E, C] } }, { event: [C, E] })).toBeUndefined());
  it('is the saved baseline for a change', () => {
    const doc = { notifications: { event: [C] } };
    expect(changedNotificationsBaseline(doc, { ...notificationSettingsOf(doc), event: [] })).toEqual(savedNotificationsOf(doc));
  });
  it('leaves a repaired invoice out, so that it is written with the change', () => {
    const doc = { notifications: { invoice: [], chat: [C] } };
    const edited = { ...notificationSettingsOf(doc), event: [] };
    const baseline = changedNotificationsBaseline(doc, edited);
    expect(baseline).not.toHaveProperty('invoice');
    expect(notificationDiff(baseline ?? {}, edited)).toEqual({ event: [], invoice: [E, C] });
  });
});

describe('withNotificationChannel', () => {
  it('switches a channel on, in canonical order', () =>
    expect(withNotificationChannel({ news: [C] }, 'news', P, true)).toEqual({ news: [P, C] }));
  it('switching the last channel off leaves an empty list, also for invoice', () => {
    expect(withNotificationChannel({ task: [C] }, 'task', C, false)).toEqual({ task: [] });
    expect(withNotificationChannel({ invoice: [E] }, 'invoice', E, false)).toEqual({ invoice: [] });
  });
  it('keeps the other sources and never changes its input', () => {
    const before = { news: [E, C], chat: [C] };
    expect(withNotificationChannel(before, 'news', E, false)).toEqual({ news: [C], chat: [C] });
    expect(before).toEqual({ news: [E, C], chat: [C] });
  });
  it('never adds a channel the source does not offer', () =>
    expect(withNotificationChannel({ task: [C] }, 'task', E, true)).toEqual({ task: [C] }));
  it('starts from nothing for a missing source', () =>
    expect(withNotificationChannel({}, 'event', C, true)).toEqual({ event: [C] }));
});

describe('visibleNotificationSources', () => {
  it('shows all sources when every block is on', () => expect(visibleNotificationSources(() => true)).toEqual([...NOTIFICATION_SOURCES]));
  it('hides sources of a switched-off block', () => {
    const visible = visibleNotificationSources((id) => id !== 'chat');
    expect(visible).not.toContain('chat');
    expect(visible).not.toContain('membership');
    expect(visible).toContain('invoice');
  });
});

describe('withChatForInvoice', () => {
  const sources = visibleNotificationSources((id) => id !== 'chat');

  it('adds the hidden chat row in table order while invoices come in-app and chat does not', () => {
    const shown = withChatForInvoice(sources, { invoice: [C], chat: [E] });
    expect(shown).toEqual(NOTIFICATION_SOURCES.filter((source) => source !== 'membership'));
  });
  it('keeps the sources when chat is in-app, or invoices are not', () => {
    expect(withChatForInvoice(sources, { invoice: [C], chat: [C] })).toEqual(sources);
    expect(withChatForInvoice(sources, { invoice: [E], chat: [] })).toEqual(sources);
  });
  it('does not add chat twice', () =>
    expect(withChatForInvoice(NOTIFICATION_SOURCES, { invoice: [C], chat: [] })).toEqual([...NOTIFICATION_SOURCES]));
});
