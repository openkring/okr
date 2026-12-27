import { getFirestore } from 'firebase-admin/firestore';
import { CalEventCollection, CalEventModel } from '@okr/shared-models';

import { computeWindow } from '../feed.util';
import { loadAllowedCalendarKeys } from '../membership-calendars';
import { isEventInView, SyncContext } from './select.logic';

export async function loadSyncContext(tenantId: string, personKey: string, today: string): Promise<SyncContext> {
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
    .filter(key => key.length > 0 && !key.includes('/'));
  return { tenantId, personKey, allowedCalendarKeys, invitedEventKeys: [...new Set(invitedEventKeys)], ...computeWindow(today) };
}

/** Calendar events, personal events and invited events, each once, filtered by `isEventInView`. */
export async function loadViewEvents(ctx: SyncContext): Promise<CalEventModel[]> {
  const db = getFirestore();
  const collection = db.collection(CalEventCollection);
  const base = collection
    .where('isArchived', '==', false)
    .where('startDate', '>=', ctx.from)
    .where('startDate', '<=', ctx.to);

  // `array-contains-any` takes at most 30 values
  const chunks: string[][] = [];
  for (let i = 0; i < ctx.allowedCalendarKeys.length; i += 30) chunks.push(ctx.allowedCalendarKeys.slice(i, i + 30));

  const [queried, invited] = await Promise.all([
    Promise.all([
      ...chunks.map(chunk => base.where('calendars', 'array-contains-any', chunk).get()),
      base.where('calendars', '==', []).where('tenants', 'array-contains', ctx.tenantId).get(),
    ]),
    ctx.invitedEventKeys.length > 0
      ? db.getAll(...ctx.invitedEventKeys.map(key => collection.doc(key)))
      : Promise.resolve([]),
  ]);

  const events = new Map<string, CalEventModel>();
  for (const doc of [...queried.flatMap(snap => snap.docs), ...invited]) {
    const data = doc.data();
    if (data) events.set(doc.id, { ...data, okey: doc.id } as CalEventModel);
  }
  return [...events.values()].filter(e => isEventInView(e, ctx));
}
