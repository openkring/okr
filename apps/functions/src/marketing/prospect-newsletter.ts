// apps/functions/src/marketing/prospect-newsletter.ts
//
// A revoked prospect must stop getting the newsletter it was invited to (spec 1.192 phase 2). The
// subscription carries `prospectKey`; this ends every active one of the tenant. The person and its addresses
// stay (they are removed by the erasure path), only the subscription gets a `dateOfExit`.

import { logger } from 'firebase-functions/v2';
import type { Firestore } from 'firebase-admin/firestore';

import { NewsletterSubscriptionCollection } from '@okr/shared-models';

import { isActiveSubscription } from '../newsletter/tenant-link.logic';

/** Sets `dateOfExit = today` on the prospect's active subscriptions of `tenantId`; returns how many ended. */
export async function endProspectSubscriptions(db: Firestore, tenantId: string, prospectKey: string, today: string): Promise<number> {
  if (!tenantId || !prospectKey) return 0;
  const ended = await db.runTransaction(async (tx) => {
    const snap = await tx.get(db.collection(NewsletterSubscriptionCollection)
      .where('tenants', 'array-contains', tenantId)
      .where('prospectKey', '==', prospectKey));
    const active = snap.docs.filter((d) => isActiveSubscription(d.data()));
    for (const d of active) tx.update(d.ref, { dateOfExit: today });
    return active.length;
  });
  if (ended > 0) logger.info(`endProspectSubscriptions: ended ${ended} subscription(s) in ${tenantId}`);
  return ended;
}
