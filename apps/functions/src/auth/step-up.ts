// Step-up (spec 1.228, Plan F): a signed-in person confirms that they are at the device now, by password (callable
// `stepUp`) or by passkey (ops stepUpOptions / stepUpVerify of the callable `passkey`). Both answer with a custom token
// that carries the proof (`authProof`), which requireFreshSignIn (_shared/step-up.ts) accepts for 5 minutes.
//
// - Password and passkey share one limit: 5 failures per user in 15 minutes. A slot is reserved before the check, so
//   parallel attempts cannot slip past, and given back unless the check itself said no.
// - A failure is recorded as `stepUpFailed`, the third within 15 minutes raises the event (rule S3). An outage is no failure.
// - Every refusal of an attempt answers no earlier than 900 ms after the call started.
// - A step-up is no new sign-in: nothing is recorded as one. The sweep knows the password check of our own server
//   by the `stepUp` activity (security/sign-in-check.ts).
//
// Never logged: the password, the token, the email, the uid.
import { getAuth } from 'firebase-admin/auth';
import type { UserRecord } from 'firebase-admin/auth';
import { logger } from 'firebase-functions/v2';
import { HttpsError } from 'firebase-functions/v2/https';
import type { CallableRequest } from 'firebase-functions/v2/https';
import { evaluateStepUpRules, STEP_UP_FAIL_WINDOW_MS } from '@okr/security-event-util';
import type { SecurityActivityModel } from '@okr/shared-models';
import { checkAppCheckToken, getCallerContext } from '@okr/shared-util-functions';
import { safeErrorCode } from '../_shared/error-code';
import { isImpersonated } from '../_shared/impersonation';
import { onSecureCall } from '../_shared/secure-call';
import { signInToken } from '../_shared/step-up';
import type { AuthProof } from '../_shared/step-up';
import { checkRateLimit, refundRateLimit } from '../publicApi/rateLimit';
import { boundedGeo, checkActivity, countSince, recentActivitiesOf, withinBudget } from '../security/activity-check';
import type { Decide } from '../security/activity-check';
import { userOf } from '../security/admin-action';
import { countAttempt } from '../security/counters';
import { raiseAndNotify } from '../security/raise-and-notify';
import { originOf } from '../security/server-export';
import { tenantAppDomain } from './login-id';
import { verifyPassword, WEB_API_KEY } from './login-with-login-id';

const CF_NAME = 'stepUp';
/** A refused attempt answers no earlier than this after the call started (as the sign-in paths). */
const FAILURE_FLOOR_MS = 900;
/** Failures per user and window; without the counter there is no attempt (failClosed). */
const STEP_UP_LIMIT = { bucket: 'stepUp', limit: 5, windowMs: 15 * 60_000, failClosed: true } as const;
/** an answer waits at most this long for its record */
const RECORD_MS = 1000;
/** the part of RECORD_MS the geo lookup may use */
const RECORD_GEO_MS = 400;
/** how far back the start of a running series of failures is looked for */
const SERIES_LOOKBACK_MS = 24 * 60 * 60_000;

/** The verdict of a check; an outage is thrown. `throttled`: Firebase refused to check. */
export type StepUpVerdict = 'ok' | 'failed' | 'throttled';

/** The uid of a caller who may confirm: signed in, and not an admin acting as that person. */
export function stepUpCaller(request: CallableRequest<unknown>): string {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'user must be authenticated.');
  if (isImpersonated({ impersonatedBy: request.auth?.token?.['impersonatedBy'] })) throw new HttpsError('permission-denied', 'Das kann nur die Person selbst bestätigen.');
  return uid;
}

/** The Auth account of a uid, undefined when there is none. An outage is thrown. */
export async function authAccountOf(uid: string): Promise<UserRecord | undefined> {
  try {
    return await getAuth().getUser(uid);
  } catch (error) {
    if ((error as { code?: unknown } | undefined)?.code === 'auth/user-not-found') return undefined;
    throw error;
  }
}

/**
 * Time that decides the dedupe hour of the event: the start of the running series (failures at most 15 minutes apart),
 * so a series across a full hour stays one event. `failures` newest first.
 */
function seriesStart(failures: readonly SecurityActivityModel[], now: Date): Date {
  let start = now.getTime();
  for (const f of failures) {
    const at = Date.parse(f.at);
    if (start - at > STEP_UP_FAIL_WINDOW_MS) break;
    start = Math.min(start, at);
  }
  return new Date(start);
}

async function record(request: CallableRequest<unknown>, uid: string, type: 'stepUp' | 'stepUpFailed', method: AuthProof, functionName: string): Promise<void> {
  const at = new Date().toISOString();
  const { ip, userAgent } = originOf(request.rawRequest);
  const [user, geo] = await Promise.all([userOf(uid), boundedGeo(ip, RECORD_GEO_MS)]);
  let start = new Date();
  // read after the failure was recorded: the last of several parallel ones sees them all
  const judgeFailure: Decide = async () => {
    const now = new Date();
    const failures = await recentActivitiesOf(uid, type, SERIES_LOOKBACK_MS, now);
    start = seriesStart(failures, now);
    const r = evaluateStepUpRules(countSince(failures, type, STEP_UP_FAIL_WINDOW_MS, now));
    return { type: 'stepUpFailed', rules: r.rules, score: r.score, raise: r.rules.length > 0 };
  };
  await checkActivity(
    {
      type, uid, at, ip, functionName, authMethod: method, tenants: user.tenantId ? [user.tenantId] : [],
      personKey: user.personKey, loginName: user.loginName, userAgent: userAgent.slice(0, 512), details: { method },
    },
    ip,
    type === 'stepUpFailed' ? judgeFailure : () => ({ type: 'stepUp', rules: [], score: 0, raise: false }),
    { geo, needsHistory: false, budgetMs: RECORD_MS, raise: (input) => raiseAndNotify({ ...input, at: start }) },
  );
}

/** Records a step-up of the caller (`stepUp`, or `stepUpFailed` with rule S3). Takes at most 1 s and never throws. */
export async function recordStepUp(request: CallableRequest<unknown>, outcome: 'ok' | 'failed', method: AuthProof, functionName: string): Promise<void> {
  const uid = request.auth?.uid;
  if (!uid) return;
  await withinBudget(record(request, uid, outcome === 'ok' ? 'stepUp' : 'stepUpFailed', method, functionName).catch((error: unknown) => {
    logger.warn(`${CF_NAME}: step-up not recorded (${safeErrorCode(error)})`);
  }), RECORD_MS);
}

/**
 * One attempt of the caller: reserves a slot of the limit, runs `check` and answers with the token or a refusal.
 * An HttpsError of `check` (the request cannot be checked at all) passes through and uses no slot.
 */
export async function confirmStepUp(
  request: CallableRequest<unknown>,
  { uid, method, functionName, started, check }: { uid: string; method: AuthProof; functionName: string; started: number; check: () => Promise<StepUpVerdict> },
): Promise<{ token: string }> {
  const floor = async (): Promise<void> => {
    const wait = FAILURE_FLOOR_MS - (Date.now() - started);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  };
  const unavailable = () => new HttpsError('unavailable', 'Die Bestätigung ist im Moment nicht möglich.');
  const tooMany = () => new HttpsError('resource-exhausted', 'Zu viele Versuche');
  // a refused password check, throttled ones too, is in Google's log: by this count the sweep knows it was our server
  const countFailedSignIn = (): Promise<void> =>
    countAttempt({ kind: 'loginFailed', account: uid, known: true, ip: originOf(request.rawRequest).ip, loginName: '' });
  const giveBack = (): Promise<void> => refundRateLimit(STEP_UP_LIMIT.bucket, uid);

  const slot = await checkRateLimit(STEP_UP_LIMIT.bucket, uid, STEP_UP_LIMIT);
  if (!slot.allowed) {
    await floor();
    throw slot.unavailable ? unavailable() : tooMany();
  }

  let verdict: StepUpVerdict;
  let token = '';
  try {
    verdict = await check();
    if (verdict === 'ok') token = await signInToken(uid, method);
  } catch (error) {
    const isRefusal = error instanceof HttpsError;
    if (!isRefusal) logger.error(`${CF_NAME}: the check by ${method} failed (${safeErrorCode(error)})`);
    await Promise.all([giveBack(), floor()]);
    throw isRefusal ? error : unavailable();
  }

  if (verdict === 'ok') {
    await Promise.all([giveBack(), recordStepUp(request, 'ok', method, functionName)]);
    return { token };
  }
  if (verdict === 'throttled') {
    await Promise.all([giveBack(), floor(), countFailedSignIn()]);
    throw tooMany();
  }
  await Promise.all([floor(), recordStepUp(request, 'failed', method, functionName), countFailedSignIn()]);
  // the client tells our refusal by this message from a rejected App Check or ID token, which has the same code
  throw new HttpsError('unauthenticated', 'step-up-failed');
}

/** Whether `password` is the one of the caller's own account. */
async function checkPassword(request: CallableRequest<unknown>, uid: string, password: string): Promise<StepUpVerdict> {
  const account = await authAccountOf(uid);
  if (!account || account.disabled) return 'failed';
  if (!account.email) throw new HttpsError('failed-precondition', 'no-email');
  const { tenantId } = await getCallerContext(request, CF_NAME);
  const appCheckToken = String(request.rawRequest.headers['x-firebase-appcheck'] ?? '');
  const outcome = await verifyPassword(account.email, password, appCheckToken, await tenantAppDomain(tenantId));
  if (outcome === 'error') throw Object.assign(new Error('password check not possible'), { code: 'password-endpoint' });
  return outcome === 'invalid' ? 'failed' : outcome;
}

/** Confirms the signed-in person by password: `{ password }` → `{ token }`. */
export const stepUp = onSecureCall(CF_NAME,
  { region: 'europe-west6', enforceAppCheck: true, cors: true, secrets: [WEB_API_KEY] },
  async (request): Promise<{ token: string }> => {
    checkAppCheckToken(request, CF_NAME);
    const started = Date.now();
    const uid = stepUpCaller(request);
    const password: unknown = (request.data as { password?: unknown } | null | undefined)?.password;
    if (typeof password !== 'string' || password === '') throw new HttpsError('invalid-argument', 'password is required');
    return confirmStepUp(request, { uid, method: 'password', functionName: CF_NAME, started, check: () => checkPassword(request, uid, password) });
  },
);
