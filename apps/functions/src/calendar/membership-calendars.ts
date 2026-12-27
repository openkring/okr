import { getFirestore } from 'firebase-admin/firestore';

export interface TenantCalendar { okey: string; owner?: string; title?: string; name?: string; isPublic?: boolean; defaultIsOpen?: boolean }

/**
 * The calendars of a tenant and, of those, the ones a person reaches through a membership.
 * Resolved on every call, so that a removed membership takes effect by itself.
 * Persons are shared between tenants, hence the in-memory filter on `tenants` — Firestore allows
 * no second array-contains in one query (cf. public-calevents.ts).
 */
export async function loadMembershipCalendars(
  tenantId: string, personKey: string,
): Promise<{ calendars: TenantCalendar[]; allowedCalendarKeys: string[] }> {
  const db = getFirestore();
  const memberships = await db.collection('memberships')
    .where('memberKey', '==', personKey)
    .where('memberModelType', '==', 'person')
    .where('isArchived', '==', false)
    .get();
  const orgKeys = memberships.docs
    .filter(d => {
      const t = d.data()['tenants'];
      return Array.isArray(t) && t.includes(tenantId);
    })
    .map(d => {
      const m = d.data() as { orgKey: string; orgModelType: string };
      return `${m.orgModelType}.${m.orgKey}`;
    });

  const calendarsSnap = await db.collection('calendars')
    .where('isArchived', '==', false)
    .where('tenants', 'array-contains', tenantId)
    .get();
  const calendars = calendarsSnap.docs
    .map(d => ({ okey: d.id, ...(d.data() as Omit<TenantCalendar, 'okey'>) }));
  const allowedCalendarKeys = calendars.filter(c => orgKeys.includes(c.owner ?? '')).map(c => c.okey);
  return { calendars, allowedCalendarKeys };
}

export async function loadAllowedCalendarKeys(tenantId: string, personKey: string): Promise<string[]> {
  return (await loadMembershipCalendars(tenantId, personKey)).allowedCalendarKeys;
}
