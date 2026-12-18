// Raises a security event, pushes it to the operators and, where allowed, locks the project: the one way from a finding
// to a push or an automatic lock (spec 1.228).
import { getFirestore } from 'firebase-admin/firestore';
import { isLockAutoRule } from '@okr/security-event-util';
import { SecurityEventCollection } from '@okr/shared-models';
import type { SecurityEventModel } from '@okr/shared-models';
import { raiseEvent } from './events';
import type { RaiseEventInput } from './events';
import { lockForEvent } from './lock';
import { notifyOperators } from './operator-push';

/** Pushes the event as stored: an open event may hold more than this finding. */
async function pushStored(eventKey: string): Promise<void> {
  const event = await getFirestore().collection(SecurityEventCollection).doc(eventKey).get();
  if (event.exists) await notifyOperators({ ...(event.data() as SecurityEventModel), okey: eventKey });
}

/**
 * Raises the event, then (unless `push` is false) pushes it. A failed push does not throw.
 *
 * `autoLock` (default false): the caller allows the automatic project lock for this finding, i.e. no deploy window
 * was open at the time of the act and our own work is ruled out. It locks when the event's severity is high and a rule
 * of THIS raise (not one the event holds from before) may lock, once per event (see lockForEvent).
 *
 * Push and lock run side by side, so neither holds up the other. A failed lock throws after both are done: the event
 * stands and the caller may raise it again, which pushes no second time (the 6 h window of notifyOperators).
 */
export async function raiseAndNotify(input: RaiseEventInput, { push = true, autoLock = false }: { push?: boolean; autoLock?: boolean } = {}): Promise<void> {
  const { eventKey, severity } = await raiseEvent(input);
  const rule = autoLock && severity === 'high' ? input.rules.find(isLockAutoRule) : undefined;
  const results = await Promise.allSettled([
    rule ? lockForEvent({ eventKey, activityKey: input.activityKey, rule }) : undefined,
    push ? pushStored(eventKey) : undefined,
  ]);
  const failed = results.find((r) => r.status === 'rejected');
  if (failed) throw failed.reason;
}
