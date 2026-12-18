// setSecurityLock (spec 1.228 §4.9, Plan E): the operator locks all client writes of the project, or opens them again.
// The only way to unlock: the automatic lock never does. It works while the project is locked, because functions write
// with the Admin SDK (see lock.ts). Every change is recorded in the hash-chained history of the lock.
import { logger } from 'firebase-functions/v2';
import { HttpsError } from 'firebase-functions/v2/https';
import { checkAppCheckToken } from '@okr/shared-util-functions';
import { onSecureCall } from '../_shared/secure-call';
import { setLock } from './lock';
import type { LockInput } from './lock';
import { requireOperator } from './require-operator';

const CF_NAME = 'setSecurityLock';
const REGION = 'europe-west6';
const REASON_MAX = 500;
const EVENT_KEY = /^[A-Za-z0-9_-]{1,128}$/;

export interface SetSecurityLockRequest {
  readOnly: boolean;
  /** 1 to 500 characters */
  reason: string;
  eventKey?: string;
}

export interface SetSecurityLockResponse {
  ok: true;
  /** false when the project was in that state already: nothing was written, the first lock and its reason stay */
  changed: boolean;
}

function parseRequest(raw: unknown): Omit<LockInput, 'by'> {
  const { readOnly, reason: rawReason, eventKey } = (raw ?? {}) as Record<string, unknown>;
  if (typeof readOnly !== 'boolean') throw new HttpsError('invalid-argument', 'readOnly must be a boolean');
  const reason = typeof rawReason === 'string' ? rawReason.trim() : '';
  if (!reason || reason.length > REASON_MAX) throw new HttpsError('invalid-argument', `reason must have 1 to ${REASON_MAX} characters`);
  if (eventKey === undefined || eventKey === null || eventKey === '') return { readOnly, reason, eventKey: '' };
  if (typeof eventKey !== 'string' || !EVENT_KEY.test(eventKey)) throw new HttpsError('invalid-argument', 'eventKey is invalid');
  return { readOnly, reason, eventKey };
}

/** setSecurityLock callable, operator only. */
export const setSecurityLock = onSecureCall(CF_NAME, { region: REGION, enforceAppCheck: true, cors: true }, async (request): Promise<SetSecurityLockResponse> => {
  checkAppCheckToken(request, CF_NAME);
  const operator = await requireOperator(request.auth?.uid, CF_NAME);
  const input = parseRequest(request.data);
  const changed = await setLock({ ...input, by: operator });
  logger.info(`${CF_NAME}: readOnly ${input.readOnly}, changed ${changed}`);
  return { ok: true, changed };
});
