// Raises a security event and pushes it to the operators: the one way from a finding to a push (spec 1.228).
import { getFirestore } from 'firebase-admin/firestore';
import { SecurityEventCollection } from '@okr/shared-models';
import type { SecurityEventModel } from '@okr/shared-models';
import { raiseEvent } from './events';
import type { RaiseEventInput } from './events';
import { notifyOperators } from './operator-push';

/** Raises the event, then pushes it as stored: an open event may hold more than this finding. A failed push does not throw. */
export async function raiseAndNotify(input: RaiseEventInput): Promise<void> {
  const { eventKey } = await raiseEvent(input);
  const event = await getFirestore().collection(SecurityEventCollection).doc(eventKey).get();
  if (event.exists) await notifyOperators({ ...(event.data() as SecurityEventModel), okey: eventKey });
}
