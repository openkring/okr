// Raising an event that must not get lost (spec 1.228, Plan E): shared by the audit path and the write counters.
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { SecurityActivityCollection } from '@okr/shared-models';
import { safeErrorCode } from '../_shared/error-code';
import { withinBudget } from './activity-check';
import type { RaiseEventInput } from './events';
import { raiseAndNotify } from './raise-and-notify';

/** the pause after the first failed attempt to raise an event; each further one is twice as long */
const FIRST_PAUSE_MS = 200;

/**
 * Marks the activity with what a later raise needs: `details.raiseFailed` and the lock as it was decided
 * (`details.autoLock`). Without `autoLock` both are cleared. Never throws.
 */
async function markRaise(caller: string, id: string, autoLock?: boolean): Promise<void> {
  const isFailed = autoLock !== undefined;
  try {
    await getFirestore().collection(SecurityActivityCollection).doc(id).update({
      'details.raiseFailed': isFailed ? 'true' : FieldValue.delete(),
      'details.autoLock': isFailed ? String(autoLock) : FieldValue.delete(),
    });
  } catch (error) {
    logger.warn(`${caller}: marking the activity failed (${safeErrorCode(error)})`);
  }
}

/** Why the raise failed for good (an error code), or '' when it went through. Starts no attempt after the deadline or once `state.givenUp`. */
async function tryRaise(input: RaiseEventInput, o: RaiseSurelyOptions, state: { givenUp: boolean }): Promise<string> {
  for (let pause = FIRST_PAUSE_MS; ; pause *= 2) {
    try {
      await raiseAndNotify(input, { autoLock: o.autoLock });
      return '';
    } catch (error) {
      if (!state.givenUp && Date.now() + pause < o.deadline) {
        await new Promise((resolve) => { setTimeout(resolve, pause); });
        if (!state.givenUp) continue;
      }
      return safeErrorCode(error) || 'unknown';
    }
  }
}

export interface RaiseSurelyOptions {
  /** names the function in the log */
  caller: string;
  autoLock: boolean;
  /** the raising stops here (ms since the epoch) */
  deadline: number;
  /** the activity carries the mark of an earlier failed raise: a raise that goes through clears it */
  pending?: boolean;
}

/**
 * Raises the event, trying again with growing pauses until the deadline (eight attempts in 27 s): a burst may end with
 * this run, and then nobody else raises it. When it fails for good the activity (`input.activityKey`) is marked
 * `details.raiseFailed` with the decided `details.autoLock`, and a later run can raise it (`pending`).
 * The attempts for one finding land in the same event; an attempt that failed after storing it counted already, so a
 * count that is not given can be too high by the number of such attempts. False when it failed for good. Never throws.
 */
export async function raiseSurely(input: RaiseEventInput, o: RaiseSurelyOptions): Promise<boolean> {
  const state = { givenUp: false };
  const failure = await withinBudget(tryRaise(input, o, state), Math.max(0, o.deadline - Date.now())) ?? 'timeout';
  state.givenUp = true;
  if (failure) {
    logger.error(`${o.caller}: raising ${input.type} failed for good (${failure})`);
    await markRaise(o.caller, input.activityKey, o.autoLock);
    return false;
  }
  if (o.pending) await markRaise(o.caller, input.activityKey);
  return true;
}
