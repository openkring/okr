import { getFirestore } from 'firebase-admin/firestore';
import { CalEventCollection, CalEventModel } from '@okr/shared-models';

import { computeWindow } from '../feed.util';
import { loadAllowedCalendarKeys } from '../membership-calendars';
import { isEventInView, SyncContext } from './select.logic';

export async function loadSyncContext(tenantId: string, personKey: string, today: string): Promise<SyncContext> {
  const window = computeWindow(today);
  // a user without a person gets nothing — never query for the empty key
  if (!personKey) return { tenantId, personKey, allowedCalendarKeys: [], invitedEventKeys: [], ...window };
  const [allowedCalendarKeys, invitations] = await Promise.all([
    loadAllowedCalendarKeys(tenantId, personKey),
    getFirestore().collection('invitations')
      .where('inviteeKey', '==', personKey)
      .where('isArchived', '==', false)
      .get(),
  ]);
  const invitedEventKeys = invitations.docs
    .map(d => d.data() as { tenants?: string[]; caleventKey?: string })
    .filter(i => i.tenants?.includes(tenantId))
    .map(i => i.caleventKey ?? '')
    .filter(key => key.length > 0);
  return { tenantId, personKey, allowedCalendarKeys, invitedEventKeys: [...new Set(invitedEventKeys)], ...window };
}

/**
 * All non-archived events of a tenant in the window, unfiltered: one load serves every member of
 * that tenant. `attendees[]` holds objects, so a member's own sign-ups cannot be queried by key.
 */
export async function loadTenantEvents(tenantId: string, from: string, to: string): Promise<CalEventModel[]> {
  const snap = await getFirestore().collection(CalEventCollection)
    .where('tenants', 'array-contains', tenantId)
    .where('isArchived', '==', false)
    .where('startDate', '>=', from)
    .where('startDate', '<=', to)
    .get();
  return snap.docs.map(d => ({ ...d.data(), okey: d.id }) as CalEventModel);
}

/** The events of one member. Pass `tenantEvents` (same tenant and window) when loading many members. */
export async function loadViewEvents(ctx: SyncContext, tenantEvents?: CalEventModel[]): Promise<CalEventModel[]> {
  if (!ctx.personKey) return [];
  const events = tenantEvents ?? await loadTenantEvents(ctx.tenantId, ctx.from, ctx.to);
  return events.filter(e => isEventInView(e, ctx));
}
