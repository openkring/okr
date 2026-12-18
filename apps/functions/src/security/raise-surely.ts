// Raising an event that must not get lost (spec 1.228, Plan E): shared by the audit path and the write counters.
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { SecurityActivityCollection } from '@okr/shared-models';
import { safeErrorCode } from '../_shared/error-code';
import { withinBudget } from './activity-check';
import type { RaiseEventInput } from './events';
import { raiseAndNotify } from './raise-and-notify';

/** the pauses between the three attempts to raise an event */
const RAISE_PAUSES_MS: readonly number[] = [200, 500];

/** Sets or clears `details.raiseFailed` on the activity. Never throws. */
async function markRaise(caller: string, id: string, failed: boolean): Promise<void> {
  try {
    await getFirestore().collection(SecurityActivityCollection).doc(id)
      .update({ 'details.raiseFailed': failed ? 'true' : FieldValue.delete() });
  } catch (error) {
    logger.warn(`${caller}: marking the activity failed (${safeErrorCode(error)})`);
  }
}

/** Why the raise failed for good (an error code), or '' when it went through. Starts no attempt once `state.givenUp`. */
async function tryRaise(input: RaiseEventInput, autoLock: boolean, state: { givenUp: boolean }): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      await raiseAndNotify(input, { autoLock });
      return '';
    } catch (error) {
      if (attempt < RAISE_PAUSES_MS.length && !state.givenUp) {
        await new Promise((resolve) => { setTimeout(resolve, RAISE_PAUSES_MS[attempt]); });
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
 * Raises the event, trying again after a failure until the deadline. When it fails for good the activity
 * (`input.activityKey`) is marked `details.raiseFailed`, and a later run can raise it (`pending`).
 * The attempts for one finding land in the same event; an attempt that failed after storing it counted already, so
 * with three attempts a count that is not given can be up to two too high. False when it failed for good. Never throws.
 */
export async function raiseSurely(input: RaiseEventInput, o: RaiseSurelyOptions): Promise<boolean> {
  const state = { givenUp: false };
  const failure = await withinBudget(tryRaise(input, o.autoLock, state), Math.max(0, o.deadline - Date.now())) ?? 'timeout';
  state.givenUp = true;
  if (failure) {
    logger.error(`${o.caller}: raising ${input.type} failed for good (${failure})`);
    await markRaise(o.caller, input.activityKey, true);
    return false;
  }
  if (o.pending) await markRaise(o.caller, input.activityKey, false);
  return true;
}
