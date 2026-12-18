// Raising an event that must not get lost (spec 1.228, Plan E): shared by the audit path and the write counters.
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { SecurityActivityCollection } from '@okr/shared-models';
import type { SecurityActivityModel } from '@okr/shared-models';
import { SECURITY_EVENT_TYPES, SECURITY_SEVERITIES } from '@okr/security-event-util';
import { safeErrorCode } from '../_shared/error-code';
import { withinBudget } from './activity-check';
import type { RaiseEventInput } from './events';
import { hash16 } from './counters';
import { raiseAndNotify } from './raise-and-notify';

/** the pause after the first failed attempt to raise an event; each further one is twice as long */
const FIRST_PAUSE_MS = 200;

/** `details.raiseInput<n>`: the stored raise, in pieces: an indexed string stays below 1500 BYTES */
const INPUT_KEY = 'raiseInput';
const INPUT_CHUNK_BYTES = 1400;
const INPUT_CHUNKS = 4;
/** a subject that does not fit is cut to this many characters, then `#` and the hash of the whole */
const SHORT_SUBJECT = 200;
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

/** The text in pieces of at most `INPUT_CHUNK_BYTES` bytes, cut between code points (never inside a surrogate pair). Pure. */
function chunksOf(text: string): string[] {
  const chunks: string[] = [];
  let current = '';
  let bytes = 0;
  for (const ch of text) {
    const size = Buffer.byteLength(ch);
    if (bytes + size > INPUT_CHUNK_BYTES) {
      chunks.push(current);
      current = '';
      bytes = 0;
    }
    current += ch;
    bytes += size;
  }
  return current ? [...chunks, current] : chunks;
}

const storedOf = (input: RaiseEventInput, subject: string): StoredRaise => ({
  activityKey: input.activityKey, type: input.type, tenants: input.tenants, subject, rules: input.rules, score: input.score,
  ...(input.severity ? { severity: input.severity } : {}), ...(input.count === undefined ? {} : { count: input.count }),
  at: (input.at ?? new Date()).toISOString(), ...(input.fields.uid ? { uid: input.fields.uid } : {}),
});

/**
 * The input as stored with a failed raise (`details.raiseInput0..3`). One that does not fit is reduced, never dropped: the event's
 * details are not stored at all (the pickup takes them from the activity), and the subject is cut to its first 200 characters,
 * `#` and its hash16; rule, type, score, severity, count and time stay. `reduced` says so. Pure.
 */
export function storedRaiseOf(input: RaiseEventInput): { fields: Record<string, string>; reduced: boolean } {
  let chunks = chunksOf(JSON.stringify(storedOf(input, input.subject)));
  const reduced = chunks.length > INPUT_CHUNKS;
  if (reduced) chunks = chunksOf(JSON.stringify(storedOf(input, `${[...input.subject].slice(0, SHORT_SUBJECT).join('')}#${hash16(input.subject)}`)));
  return { fields: Object.fromEntries(chunks.slice(0, INPUT_CHUNKS).map((c, i) => [`${INPUT_KEY}${i}`, c])), reduced };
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
    const strings = (v: unknown): boolean => Array.isArray(v) && v.every((x) => typeof x === 'string');
    if (!s.activityKey || !s.subject || !SECURITY_EVENT_TYPES.includes(s.type) || (s.severity !== undefined && !SECURITY_SEVERITIES.includes(s.severity))
      || !strings(s.rules) || !strings(s.tenants) || typeof s.score !== 'number' || Number.isNaN(at.getTime())) return undefined;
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
    const { fields, reduced } = storedRaiseOf(input);
    if (reduced && autoLock !== undefined) logger.warn(`${caller}: the raise to store was reduced (subject)`);
    await getFirestore().collection(SecurityActivityCollection).doc(id).update(autoLock === undefined ? clearedMarks() : {
      ...clearedMarks(), 'details.raiseFailed': 'true', 'details.autoLock': String(autoLock),
      ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [`details.${k}`, v])),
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
export async function raiseSurely(given: RaiseEventInput, o: RaiseSurelyOptions): Promise<boolean> {
  // the time of the act is fixed before the first attempt: a retry after the full hour and the pickup keep one dedupe key
  const input: RaiseEventInput = { ...given, at: given.at ?? new Date() };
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
