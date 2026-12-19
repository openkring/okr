// Step-up (spec 1.228, Plan F): a sensitive action needs a sign-in that proves the person is at the device now.
//
// Fresh means: the sign-in is at most 300 s old AND it was proved by a password (Firebase `password` provider, or
// our own custom token with `authProof: 'password'`) or a passkey (`authProof: 'passkey'`). A custom token without
// `authProof` (app switch, file-sync login code, impersonation) proves nothing about the person.
// The switch is `security-counters/stepUp` { enforce, at } (scripts/security-step-up.mjs); without it the check only
// logs «would ask». A failed or slow read of the switch never blocks: last known value, else observe, and a new read
// after 5 s.
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { HttpsError } from 'firebase-functions/v2/https';
import { SecurityCountersCollection } from '@okr/shared-models';
import { hash16 } from '../security/counters';
import { atMost } from './at-most';
import { isImpersonated } from './impersonation';

export type AuthProof = 'password' | 'passkey';

export interface StepUpToken {
  auth_time?: number;
  firebase?: { sign_in_provider?: string };
  authProof?: unknown;
  impersonatedBy?: unknown;
}

export const STEP_UP_DOC = 'stepUp';
/** a sign-in counts as fresh this long (s) */
export const FRESH_SECONDS = 300;
/** clock difference tolerated for an auth_time in the future (s) */
const CLOCK_SKEW_SECONDS = 60;
/** the switch is read at most once per this long (ms) */
export const STEP_UP_CACHE_MS = 60_000;
/** after a failed or timed-out read the switch is read again after this long (ms) */
export const STEP_UP_RETRY_MS = 5_000;
/** the read of the switch gives up after this long (ms) */
export const STEP_UP_READ_MS = 1500;

/** Whether the token proves a password or passkey sign-in at most FRESH_SECONDS ago. Pure. */
export function isFreshSignIn(token: StepUpToken | undefined, nowMs: number): boolean {
  if (!token || isImpersonated(token)) return false;
  const authTime = token.auth_time;
  if (typeof authTime !== 'number' || !Number.isFinite(authTime)) return false;
  const age = nowMs / 1000 - authTime;
  if (age > FRESH_SECONDS || age < -CLOCK_SKEW_SECONDS) return false;
  return token.firebase?.sign_in_provider === 'password' || token.authProof === 'password' || token.authProof === 'passkey';
}

let cache: { enforce: boolean; readAt: number; keepMs: number } | undefined;

/** Forgets the cached switch (tests). */
export function resetStepUpCache(): void {
  cache = undefined;
}

/** The switch: true = refuse a stale sign-in. Cached for 60 s; a failed or slow read keeps the last value (false when none) for 5 s. Never throws. */
export async function stepUpEnforced(nowMs: number = Date.now()): Promise<boolean> {
  if (cache && nowMs >= cache.readAt && nowMs - cache.readAt < cache.keepMs) return cache.enforce;
  let value: boolean | undefined;
  try {
    await atMost(STEP_UP_READ_MS, getFirestore().collection(SecurityCountersCollection).doc(STEP_UP_DOC).get()
      .then((snap) => { value = snap.exists ? snap.data()?.['enforce'] === true : false; })
      .catch(() => undefined));
  } catch {
    value = undefined;
  }
  cache = { enforce: value ?? cache?.enforce ?? false, readAt: nowMs, keepMs: value === undefined ? STEP_UP_RETRY_MS : STEP_UP_CACHE_MS };
  return cache.enforce;
}

/**
 * Call after the role check and before any effect. A fresh sign-in passes without a read; a stale one is refused with
 * `failed-precondition` / `reauth-required` when the switch is on, else only logged.
 */
export async function requireFreshSignIn(request: { auth?: { uid: string; token?: object } }, functionName: string): Promise<void> {
  if (isFreshSignIn(request.auth?.token as StepUpToken | undefined, Date.now())) return;
  if (await stepUpEnforced()) throw new HttpsError('failed-precondition', 'reauth-required');
  logger.info(`stepUp: ${functionName} would ask for a fresh sign-in (observe)`, { functionName, reason: 'stale-sign-in', who: hash16(request.auth?.uid ?? '') });
}

/** A custom token that carries the proof of how the person signed in. */
export function signInToken(uid: string, proof: AuthProof): Promise<string> {
  return getAuth().createCustomToken(uid, { authProof: proof });
}
