import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import type { Firestore } from 'firebase-admin/firestore';

import { CongratsCollection, CongratsModel, PersonCollection } from '@okr/shared-models';
import { getFullName, zurichStoreDate } from '@okr/shared-util-core';

/** What to do with a card that waits for its date. Pure. `personTenants` undefined = the person is gone. */
export function congratsDue(card: Partial<CongratsModel>, personTenants: readonly string[] | undefined, today: string): 'wait' | 'deliver' | 'delete' | 'refuse' {
  if (!/^\d{8}$/.test(card.date ?? '') || (card.date as string) > today) return 'wait';
  if (!personTenants) return 'delete';
  // the client chooses the recipient: a card must not reach into an app its author does not belong to
  return personTenants.includes(card.tenants?.[0] ?? '') ? 'deliver' : 'refuse';
}

/**
 * Hands over every card whose date has come (spec 1.251 §5). From then on the recipient can read it and the author
 * can no longer change it. One failing card does not stop the others.
 */
export async function runCongratsDelivery(now: Date = new Date(), db: Firestore = getFirestore()): Promise<void> {
  const today = zurichStoreDate(now);
  const waiting = await db.collection(CongratsCollection).where('delivered', '==', false).get();
  for (const doc of waiting.docs) {
    try {
      const card = doc.data() as Partial<CongratsModel>;
      if (congratsDue(card, [], today) === 'wait') continue; // saves the read of the person
      const person = card.recipientKey ? await db.collection(PersonCollection).doc(card.recipientKey).get() : undefined;
      const tenants = person?.exists ? ((person.get('tenants') as string[] | undefined) ?? []) : undefined;
      const action = congratsDue(card, tenants, today);
      // lastUpdateTime: a change of the author at this very moment wins, the next run delivers it
      // authorName comes from the client; the rules guarantee authorKey, so the name on the envelope is looked up here
      if (action === 'deliver') {
        const author = card.authorKey ? await db.collection(PersonCollection).doc(card.authorKey).get() : undefined;
        const authorName = author?.exists ? getFullName(author.get('firstName') ?? '', author.get('lastName') ?? '') : '';
        await doc.ref.update({ delivered: true, authorName }, { lastUpdateTime: doc.updateTime });
      }
      else if (action === 'delete') await doc.ref.delete();
      logger.info(`runCongratsDelivery: ${doc.id} ${action}`);
    } catch (error) {
      logger.error(`runCongratsDelivery: ${doc.id} not delivered`, error as Error);
    }
  }
}
