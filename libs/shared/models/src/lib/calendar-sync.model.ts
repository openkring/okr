import { DEFAULT_DATETIME, DEFAULT_KEY, DEFAULT_TENANTS } from '@okr/shared-constants';

/**
 * Calendar sync (spec 1.244): a member's connection to their Google account, to whose calendar
 * Kring writes. Doc id = '<uid>_<tenantId>'. Read by its owner only, written by Cloud Functions only.
 */
export class CalendarSyncModel {
  public okey = DEFAULT_KEY; // '<uid>_<tenantId>'
  public tenants: string[] = DEFAULT_TENANTS;
  public personKey = DEFAULT_KEY;
  public accountEmail = ''; // the connected Google account
  public state: 'active' | 'error' | 'revoked' = 'active';
  public syncedAt = DEFAULT_DATETIME;
  public error = ''; // i18n key, '' = no error

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const CalendarSyncCollection = 'calendar-syncs';
export const CalendarSyncModelName = 'calendarSync';
