// Raising an event that must not get lost (spec 1.228, Plan E): shared by the audit path and the write counters.
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { SecurityActivityCollection } from '@okr/shared-models';
import type { SecurityActivityModel } from '@okr/shared-models';
import { safeErrorCode } from '../_shared/error-code';
import { withinBudget } from './activity-check';
import type { RaiseEventInput } from './events';
import { raiseAndNotify } from './raise-and-notify';

/** the pause after the first failed attempt to raise an event; each further one is twice as long */
const FIRST_PAUSE_MS = 200;

/** `details.raiseInput<n>`: the stored raise, in pieces: an indexed string stays below 1500 bytes */
const INPUT_KEY = 'raiseInput';
const INPUT_CHUNK = 1000;
const INPUT_CHUNKS = 4;
const inputKeys = (): string[] => Array.from({ length: INPUT_CHUNKS }, (_, i) => `${INPUT_KEY}${i}`);

/** What a later raise needs of the input, as the activity stores it. */
interface StoredRaise {
  activityKey: string;
  type: RaiseEventInput['type'];
  tenants: string[];
  subject: string;
  rules: string[];
  score: number;
  severity?: RaiseEventInput['severity'];
  count?: number;
  /** ISO time of the act: decides the dedupe hour */
  at: string;
  uid?: string;
}

/** The input as stored with a failed raise (`details.raiseInput0..3`); '' when it does not fit. Pure. */
export function storedRaiseOf(input: RaiseEventInput): Record<string, string> {
  const stored: StoredRaise = {
    activityKey: input.activityKey, type: input.type, tenants: input.tenants, subject: input.subject, rules: input.rules, score: input.score,
    ...(input.severity ? { severity: input.severity } : {}), ...(input.count === undefined ? {} : { count: input.count }),
    at: (input.at ?? new Date()).toISOString(), ...(input.fields.uid ? { uid: input.fields.uid } : {}),
  };
  const json = JSON.stringify(stored);
  if (json.length > INPUT_CHUNK * INPUT_CHUNKS) return {};
  return Object.fromEntries(Array.from({ length: Math.ceil(json.length / INPUT_CHUNK) }, (_, i) => [`${INPUT_KEY}${i}`, json.slice(i * INPUT_CHUNK, (i + 1) * INPUT_CHUNK)]));
}

/**
 * The raise a marked activity stands for, exactly as the original caller made it (its `fields` come from the activity's own
 * fields, `details` without the marks). Undefined when the activity carries no readable data.
 */
export function raiseInputOf(activity: Partial<SecurityActivityModel>): RaiseEventInput | undefined {
  const details = activity.details ?? {};
  try {
    const json = inputKeys().map((k) => details[k] ?? '').join('');
    const s = JSON.parse(json) as StoredRaise;
    const at = new Date(s.at);
    if (!s.activityKey || !s.type || !s.subject || !Array.isArray(s.rules) || !Array.isArray(s.tenants) || typeof s.score !== 'number' || Number.isNaN(at.getTime())) return undefined;
    const kept = Object.fromEntries(Object.entries(details).filter(([k]) => k !== 'raiseFailed' && k !== 'autoLock' && !k.startsWith(INPUT_KEY)));
    return {
      type: s.type, tenants: s.tenants, subject: s.subject, rules: s.rules, score: s.score, activityKey: s.activityKey, at,
      ...(s.severity ? { severity: s.severity } : {}), ...(s.count === undefined ? {} : { count: s.count }),
      fields: {
        ...(s.uid ? { uid: s.uid } : {}), ...(activity.loginName ? { loginName: activity.loginName } : {}), ...(activity.ip ? { ip: activity.ip } : {}),
        ...(activity.userAgent ? { userAgent: activity.userAgent } : {}), details: kept,
      },
    };
  } catch {
    return undefined;
  }
}

/** Without a stored decision both marks and the stored raise are cleared. */
export const clearedMarks = (): Record<string, unknown> =>
  Object.fromEntries(['raiseFailed', 'autoLock', ...inputKeys()].map((k) => [`details.${k}`, FieldValue.delete()]));

/**
 * Marks the activity with what a later raise needs: `details.raiseFailed`, the lock as it was decided (`details.autoLock`)
 * and the raise itself (`details.raiseInput<n>`). Without `autoLock` all of them are cleared. Never throws.
 */
async function markRaise(caller: string, id: string, input: RaiseEventInput, autoLock?: boolean): Promise<void> {
  try {
    await getFirestore().collection(SecurityActivityCollection).doc(id).update(autoLock === undefined ? clearedMarks() : {
      ...clearedMarks(), 'details.raiseFailed': 'true', 'details.autoLock': String(autoLock),
      ...Object.fromEntries(Object.entries(storedRaiseOf(input)).map(([k, v]) => [`details.${k}`, v])),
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
  /** the lock decision a failed raise stores (default: `autoLock`); the pickup keeps the one stored with the first failure */
  storeAutoLock?: boolean;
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
    await markRaise(o.caller, input.activityKey, input, o.storeAutoLock ?? o.autoLock);
    return false;
  }
  if (o.pending) await markRaise(o.caller, input.activityKey, input);
  return true;
}
