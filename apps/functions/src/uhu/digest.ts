// apps/functions/src/uhu/digest.ts
//
// runUhuDigest (spec 1.188 B5): the Monday `uhuDigest` job (morningJobs). A person who follows topics
// (`uhu-follows/{personKey}`) gets ONE push listing the library entries published in the last seven days in those
// topics, written by someone else. Nothing new in the library: nothing else is read. A follower without a home club
// or whose club has UHU off is skipped; a malformed follow document (topicKeys not an array, non-string items) is
// treated as «no topics». A failing follower never stops the others.

import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';

import { UhuFollowCollection, UhuLibraryCollection, UhuLibraryEntryModel } from '@okr/shared-models';
import { UHU_TENANT } from '@okr/shared-util-core';
import { digestWindowStart, isUhuEnabled, selectDigestEntries, UHU_LIBRARY_PATH, uhuDigestMessage } from '@okr/social-uhu-util';

import { pushToPersons } from '../srv/push';
import { bestEffort, tenantOfPerson } from './shared';

const CONTEXT = 'uhuDigest';

/** Monday in Zurich: the day of the weekly UHU digest. */
export function isMondayInZurich(now: Date): boolean {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', weekday: 'short' }).format(now) === 'Mon';
}

export async function runUhuDigest(now: Date): Promise<{ followers: number; pushed: number }> {
  const db = getFirestore();
  const snap = await db.collection(UhuLibraryCollection)
    .where('tenants', 'array-contains', UHU_TENANT)
    .where('state', '==', 'published')
    .where('isArchived', '==', false)
    .where('publishedAt', '>=', digestWindowStart(now))
    .orderBy('publishedAt', 'desc')
    .get();
  const entries = snap.docs.map((d) => Object.assign(new UhuLibraryEntryModel(), d.data(), { okey: d.id }));
  if (entries.length === 0) return { followers: 0, pushed: 0 };

  const follows = await db.collection(UhuFollowCollection).get();
  const enabledByTenant = new Map<string, boolean>();
  let pushed = 0;

  for (const follow of follows.docs) {
    try {
      const raw = follow.data()['topicKeys'];
      const topicKeys = Array.isArray(raw) ? raw.filter((t): t is string => typeof t === 'string' && t !== '') : [];
      if (topicKeys.length === 0) continue;
      const mine = selectDigestEntries(entries, topicKeys, follow.id);
      if (mine.length === 0) continue;

      const tenantId = await tenantOfPerson(follow.id);
      if (!tenantId) continue;
      let enabled = enabledByTenant.get(tenantId);
      if (enabled === undefined) {
        const features = (await db.collection('app-config').doc(tenantId).get()).data()?.['enabledFeatures'];
        enabled = isUhuEnabled(Array.isArray(features) ? (features as string[]) : undefined);
        enabledByTenant.set(tenantId, enabled);
      }
      if (!enabled) continue;

      const { title, body } = uhuDigestMessage(mine.map((e) => e.title));
      await bestEffort(CONTEXT, `push to ${follow.id}`, async () => {
        await pushToPersons([follow.id], { source: 'uhu', type: 'uhu', tenantId, title, body, url: UHU_LIBRARY_PATH, channelId: 'uhu-digest' }, CONTEXT);
        pushed += 1;
      });
    } catch (err) {
      logger.warn(`${CONTEXT}: follower ${follow.id} failed:`, err);
    }
  }
  return { followers: follows.size, pushed };
}
