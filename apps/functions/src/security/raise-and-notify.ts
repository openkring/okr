// Raises a security event and pushes it to the operators: the one way from a finding to a push (spec 1.228).
import { getFirestore } from 'firebase-admin/firestore';
import { SecurityEventCollection } from '@okr/shared-models';
import type { SecurityEventModel } from '@okr/shared-models';
import { raiseEvent } from './events';
import type { RaiseEventInput } from './events';
import { notifyOperators } from './operator-push';

/**
 * Raises the event, then (unless `push` is false) pushes it as stored: an open event may hold more than this
 * finding. A failed push does not throw.
 *
 * `autoLock` (default false): the caller allows the automatic project lock for this finding, i.e. no deploy window
 * was open at the time of the act and our own work is ruled out. Not read yet: Plan E, Task 7 sets the lock from it.
 */
export async function raiseAndNotify(input: RaiseEventInput, { push = true }: { push?: boolean; autoLock?: boolean } = {}): Promise<void> {
  const { eventKey } = await raiseEvent(input);
  if (!push) return;
  const event = await getFirestore().collection(SecurityEventCollection).doc(eventKey).get();
  if (event.exists) await notifyOperators({ ...(event.data() as SecurityEventModel), okey: eventKey });
}
