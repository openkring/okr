import { describe, expect, it } from 'vitest';

import { defaultNotifications, DeliveryChannel, NOTIFICATION_SOURCES, NotificationSettings, NotificationSource, UserModel } from '@okr/shared-models';

import { filterNotificationRows, notificationDeviationsText, notificationRows, NotificationRow } from './aoc-notifications.util';

const { Chat, Email, Post } = DeliveryChannel;
const defaults = defaultNotifications();

function user(firstName: string, lastName: string, notifications: NotificationSettings = {}, over: Partial<UserModel> = {}): UserModel {
  return Object.assign(new UserModel('scs'), {
    okey: `${firstName}-${lastName}`, firstName, lastName, notifications: { ...defaultNotifications(), ...notifications },
  }, over);
}

function rowsOf(users: UserModel[], sources: readonly NotificationSource[] = NOTIFICATION_SOURCES): NotificationRow[] {
  return notificationRows(users, 'scs', defaults, sources);
}

const names = (rows: NotificationRow[]): string[] => rows.map((row) => row.name);

describe('notificationRows', () => {
  it('leaves out archived users and users of another tenant', () => {
    const rows = rowsOf([
      user('Anna', 'Muster'),
      user('Bea', 'Muster', {}, { isArchived: true }),
      user('Carl', 'Muster', {}, { tenants: ['p13'] }),
    ]);
    expect(names(rows)).toEqual(['Anna Muster']);
  });

  it('sorts by last name, then first name, with umlauts in place', () => {
    const rows = rowsOf([user('Zoe', 'Bay'), user('Urs', 'Zahn'), user('Eva', 'Äbi'), user('Adam', 'Bay')]);
    expect(names(rows)).toEqual(['Eva Äbi', 'Adam Bay', 'Zoe Bay', 'Urs Zahn']);
  });

  it('has no deviations for the default, whatever the order of the channels', () => {
    const [row] = rowsOf([user('Anna', 'Muster', { news: [Chat, Email], invitation: [Email, Chat], event: [Chat, Email] })]);
    expect(row.deviations).toEqual([]);
  });

  it('lists a source that is off', () => {
    const [row] = rowsOf([user('Anna', 'Muster', { invitation: [] })]);
    expect(row.deviations).toEqual(['invitation']);
    expect(row.settings.invitation).toEqual([]);
  });

  it('compares with the tenant default, not with the general one', () => {
    const tenantDefault = { ...defaults, invitation: [] };
    const rows = notificationRows([user('Anna', 'Muster', { invitation: [] }), user('Bea', 'Muster')], 'scs', tenantDefault, NOTIFICATION_SOURCES);
    expect(rows.map((row) => row.deviations)).toEqual([[], ['invitation']]);
  });

  it('does not list a deviation in a hidden source', () => {
    const [row] = rowsOf([user('Anna', 'Muster', { trip: [], invitation: [] })], ['invoice', 'invitation']);
    expect(row.deviations).toEqual(['invitation']);
  });

  it('reads a user from before the new field', () => {
    const old = user('Anna', 'Muster', {}, { newsDelivery: [Email] });
    delete (old as Partial<UserModel>).notifications;
    const [row] = rowsOf([old]);
    expect(row.settings.news).toEqual([Email]);
    expect(row.deviations).toContain('news');
  });

  it('gives no rows without users', () => {
    expect(rowsOf([])).toEqual([]);
  });
});

describe('filterNotificationRows', () => {
  const rows = rowsOf([
    user('Anna', 'Muster', { invitation: [] }),
    user('Bea', 'Muster', { news: [Email] }),
    user('Carl', 'Keller'),
  ]);

  it('keeps all rows without a filter', () => {
    expect(filterNotificationRows(rows, '', false, 'all')).toEqual(rows);
  });

  it('searches the name, ignoring case and outer spaces', () => {
    expect(names(filterNotificationRows(rows, ' MUST ', false, 'all'))).toEqual(['Anna Muster', 'Bea Muster']);
  });

  it('keeps only the deviating rows', () => {
    expect(names(filterNotificationRows(rows, '', true, 'all'))).toEqual(['Anna Muster', 'Bea Muster']);
  });

  it('keeps only the rows that deviate in the source', () => {
    expect(names(filterNotificationRows(rows, '', false, 'invitation'))).toEqual(['Anna Muster']);
  });

  it('combines the filters', () => {
    expect(filterNotificationRows(rows, 'bea', true, 'invitation')).toEqual([]);
  });
});

describe('notificationDeviationsText', () => {
  const texts = {
    source: { ...Object.fromEntries(NOTIFICATION_SOURCES.map((s) => [s, s])), invitation: 'Einladungen', news: 'Neuigkeiten' } as Record<NotificationSource, string>,
    channel: { [Chat]: 'In-App', [Email]: 'E-Mail', [Post]: 'Post' },
    off: 'aus',
    standard: 'Standard',
  };

  it('names each deviating source with its channels', () => {
    const [row] = rowsOf([user('Anna', 'Muster', { invitation: [], news: [Email] })]);
    expect(notificationDeviationsText(row, texts)).toBe('Neuigkeiten: E-Mail · Einladungen: aus');
  });

  it('says so when nothing deviates', () => {
    const [row] = rowsOf([user('Anna', 'Muster')]);
    expect(notificationDeviationsText(row, texts)).toBe('Standard');
  });
});
