import { CalEventModel } from '@okr/shared-models';
import { classifyStoreDate } from '@okr/shared-util-core';

import { filterMyFeed } from '../feed.util';

/** Everything that decides which events one member gets. `from`/`to` are StoreDates. */
export interface SyncContext {
  tenantId: string;
  personKey: string;
  allowedCalendarKeys: string[];
  invitedEventKeys: string[];
  from: string;
  to: string;
}

/**
 * The «my» rules of the ICS feed (`filterMyFeed`), widened by events the member is on or invited to,
 * and without proposed events and schedule-poll columns. Imported events count like any other.
 */
export function isEventInView(e: CalEventModel, ctx: SyncContext): boolean {
  if (!e.tenants?.includes(ctx.tenantId)) return false;
  if (e.isArchived || e.columnLabel || e.state === 'proposed') return false;
  if (classifyStoreDate(e.startDate) !== 'full' || e.startDate < ctx.from || e.startDate > ctx.to) return false;
  if (ctx.invitedEventKeys.includes(e.okey)) return true;
  if (ctx.personKey && e.attendees?.some(a => a.person?.key === ctx.personKey)) return true;
  return filterMyFeed([e], ctx).length > 0;
}
