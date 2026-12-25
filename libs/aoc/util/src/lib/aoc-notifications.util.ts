import { DeliveryChannel, NotificationSettings, NotificationSource, UserModel } from '@okr/shared-models';
import { getFullName, isUser, notificationDiff, notificationSettingsOf, sortPersons } from '@okr/shared-util-core';

/** One line of the AOC page «Benachrichtigungen» (spec 1.241 §10). */
export interface NotificationRow {
  /** as stored, for the baseline of a save */
  user: UserModel;
  /** '' when the user has none; the page shows a text instead */
  name: string;
  settings: Record<NotificationSource, DeliveryChannel[]>;
  /** the shown sources that differ from the tenant default */
  deviations: NotificationSource[];
}

export interface NotificationTexts {
  source: Record<NotificationSource, string>;
  channel: Record<DeliveryChannel, string>;
  /** a source without any channel */
  off: string;
  /** nothing differs from the tenant default */
  standard: string;
}

/** Non-archived users of the tenant, sorted by last name then first name; only shown sources count as deviations. */
export function notificationRows(
  users: UserModel[], tenantId: string, defaults: NotificationSettings, sources: readonly NotificationSource[],
): NotificationRow[] {
  return sortPersons(users.filter((user) => !user.isArchived && isUser(user, tenantId))).map((user) => {
    const settings = notificationSettingsOf(user);
    const diff = notificationDiff(defaults, settings);
    return {
      user,
      name: getFullName(user.firstName, user.lastName),
      settings,
      deviations: sources.filter((source) => source in diff),
    };
  });
}

/** `source` keeps the rows that differ from the default there; 'all' does not filter. */
export function filterNotificationRows(
  rows: NotificationRow[], term: string, onlyDeviating: boolean, source: NotificationSource | 'all',
): NotificationRow[] {
  const search = term.trim().toLowerCase();
  return rows.filter((row) =>
    row.name.toLowerCase().includes(search)
    && (!onlyDeviating || row.deviations.length > 0)
    && (source === 'all' || row.deviations.includes(source)));
}

/** «Einladungen: aus · Neuigkeiten: E-Mail» */
export function notificationDeviationsText(row: NotificationRow, texts: NotificationTexts): string {
  return row.deviations.map((source) => {
    const channels = row.settings[source].map((channel) => texts.channel[channel]).join(', ');
    return `${texts.source[source]}: ${channels || texts.off}`;
  }).join(' · ') || texts.standard;
}
