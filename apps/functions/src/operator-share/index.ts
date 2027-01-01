import { logger } from 'firebase-functions/v2';
import { FirestoreEvent, onDocumentCreated, QueryDocumentSnapshot } from 'firebase-functions/v2/firestore';
import { getFirestore } from 'firebase-admin/firestore';

import { PersonalRelCollection, WorkrelCollection } from '@okr/shared-models';
import { OperatorRelation, shareRelationWithOperator } from '@okr/shared-util-functions';

const REGION = 'europe-west6';

/**
 * A new personal or work relation goes to the operator tenant (bka) too, when both its sides are there.
 * Persons, orgs and addresses are handled in onPersonChange, onOrgChange and onAddressChange. Create only:
 * the update made here does not run these triggers again. Memberships, ownerships and reservations stay with the club.
 */
async function share(event: FirestoreEvent<QueryDocumentSnapshot | undefined, Record<string, string>>, kind: OperatorRelation): Promise<void> {
  if (!event.data) return;
  try {
    await shareRelationWithOperator(getFirestore(), kind, event.data);
  } catch (error) {
    logger.error(`${kind} ${event.data.id}: not shared with the operator`, { error });
  }
}

export const onPersonalRelCreated = onDocumentCreated({ document: `${PersonalRelCollection}/{id}`, region: REGION }, (e) => share(e, 'personalRel'));
export const onWorkrelCreated = onDocumentCreated({ document: `${WorkrelCollection}/{id}`, region: REGION }, (e) => share(e, 'workrel'));
