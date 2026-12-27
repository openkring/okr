// apps/functions/src/calendar/google-sync/eligibility.ts
//
// Whether a calendar sync may still run (spec 1.244). One rule for the triggers, the jobs and `syncNow`:
// the club has the `calendarsync` block, the user is there, not archived, in the club and still linked to the
// sync's person, and that person is there, not archived and in the club.

import { getFirestore } from 'firebase-admin/firestore';
import { AppConfigCollection, CalendarSyncModel, PersonCollection, UserCollection } from '@okr/shared-models';

export const FEATURE_BLOCK = 'calendarsync';

/** Returns a check for one run: the club's block is read once per tenant. */
export function eligibility(): (sync: CalendarSyncModel) => Promise<boolean> {
  const blocks = new Map<string, Promise<boolean>>();
  const read = async (collection: string, id: string) => (await getFirestore().collection(collection).doc(id).get()).data();
  const hasBlock = async (tenantId: string): Promise<boolean> => {
    const features: unknown = (await read(AppConfigCollection, tenantId))?.['enabledFeatures'];
    return Array.isArray(features) && features.includes(FEATURE_BLOCK);
  };
  const inClub = (doc: FirebaseFirestore.DocumentData | undefined, tenantId: string): boolean =>
    !!doc && doc['isArchived'] !== true && ((doc['tenants'] ?? []) as string[]).includes(tenantId);

  return async sync => {
    const [tenantId] = sync.tenants;
    let enabled = blocks.get(tenantId);
    if (!enabled) blocks.set(tenantId, enabled = hasBlock(tenantId));
    if (!(await enabled) || !sync.personKey) return false;
    // the sync's id is '<uid>_<tenantId>'
    const uid = sync.okey.slice(0, -(tenantId.length + 1));
    const [user, person] = await Promise.all([read(UserCollection, uid), read(PersonCollection, sync.personKey)]);
    return inClub(user, tenantId) && user?.['personKey'] === sync.personKey && inClub(person, tenantId);
  };
}
