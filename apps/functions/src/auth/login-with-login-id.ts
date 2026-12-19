// apps/functions/src/auth/login-with-login-id.ts
//
// Login by Benutzername (spec 1.71 §5.1). The client never learns the account's email: the password is
// verified here against Firebase Auth, and the client receives a custom token for the uid.

import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { defineSecret } from 'firebase-functions/params';
import { HttpsError } from 'firebase-functions/v2/https';

import { checkAppCheckToken } from '@okr/shared-util-functions';
import { isValidLoginId, normalizeLoginIdInput } from '@okr/user-util';

import { afterFailure, isLocked, mapSignInError, ThrottleState } from './login-id.decide';
import { findUserByLoginId, tenantAppDomain } from './login-id';
import { throttleRef } from './login-throttle';
import { atMost } from '../_shared/at-most';
import { errorCode } from '../_shared/error-code';
import { signInToken } from '../_shared/step-up';
import { countAttempt, countAttemptAfter, unknownAccountOf } from '../security/counters';
import { clientIpOf } from '../security/geo';
import { BLOCK_RECORD_MS, decideSignInBlock, recordBlocked } from '../security/sign-in-block';
import { RECORD_SIGN_IN_MS, recordSignIn } from '../security/sign-in-check';

import { onSecureCall } from '../_shared/secure-call';
const CF_NAME = 'loginWithLoginId';
// The Firebase Web API key (public — it already ships in every app's environment.ts). Declared as a
// secret purely for delivery, matching the repo convention (see DIARY_OWNER_UID in diary/list-diary-media.ts):
// every .env file is git-ignored and dist/apps/functions is rebuilt on every deploy, so a defineString
// param has nowhere to persist and would prompt on every unrelated functions deploy.
export const WEB_API_KEY = defineSecret('IDENTITY_TOOLKIT_APIKEY');
/** Every failure answers no earlier than this, so "unknown Benutzername" is not measurably faster. */
const FAILURE_FLOOR_MS = 900;
/**
 * For an account whose sign-in is blocked by country (security/sign-in-block.ts) the floor is higher, with the right and the
 * wrong password alike, so that the time does not tell which it was. 2 s, because the right password also raises the event:
 * the decision and the password check usually take well under 1 s, and the event then has BLOCK_RECORD_MS left before the
 * answer goes out (after it, Cloud Run may stop the CPU and the event would be lost). When they take longer, the answer
 * comes BLOCK_RECORD_MS after them, again for both.
 */
const BLOCKED_FLOOR_MS = 2_000;

export async function verifyPassword(email: string, password: string, appCheckToken: string, appDomain: string): Promise<'ok' | 'invalid' | 'throttled' | 'error'> {
  const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${WEB_API_KEY.value()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Firebase-AppCheck': appCheckToken, Referer: `https://${appDomain}/` },
    body: JSON.stringify({ email, password, returnSecureToken: false }),
  });
  if (response.ok) return 'ok';
  const body = await response.json().catch(() => ({})) as { error?: { message?: string } };
  return mapSignInError(body.error?.message ?? String(response.status));
}

export const loginWithLoginId = onSecureCall('loginWithLoginId',
  { region: 'europe-west6', enforceAppCheck: true, cors: true, secrets: [WEB_API_KEY] },
  async (request) => {
    checkAppCheckToken(request, CF_NAME);
    const started = Date.now();
    const data = request.data as { tenantId?: string; loginId?: string; password?: string };
    const tenantId = String(data?.tenantId ?? '');
    const loginId = normalizeLoginIdInput(String(data?.loginId ?? ''));
    const password = String(data?.password ?? '');
    if (!tenantId || !loginId || !password) throw new HttpsError('invalid-argument', 'tenantId, loginId and password are required');

    let answerAt = started + FAILURE_FLOOR_MS;
    const fail = async (code: 'unauthenticated' | 'resource-exhausted'): Promise<never> => {
      const wait = answerAt - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      throw new HttpsError(code, code === 'unauthenticated' ? 'Anmeldung nicht erfolgreich' : 'Zu viele Versuche');
    };

    // Counts a failed attempt for the security sweep (spec 1.228). It never rejects and is never
    // awaited: the answer must not wait for it beyond the failure floor, whether the name is known or not.
    const ip = clientIpOf(request.rawRequest);
    const countFailed = (found: { uid: string } | undefined): void => {
      void countAttempt({
        kind: 'loginFailed', account: found?.uid ?? unknownAccountOf(tenantId, loginId), known: !!found, ip, loginName: loginId,
      });
    };

    // Nothing that breaks the Benutzername pattern can name an account: same answer, same floor,
    // but no throttle doc — arbitrary garbage must not fill the login-throttle collection.
    if (!isValidLoginId(loginId)) return fail('unauthenticated');

    const ref = throttleRef(tenantId, loginId);
    // A cheap, non-transactional short-circuit only — the authoritative lock decision on the
    // failure path below is made inside a transaction against a freshly re-read state (fix round 1
    // #3: two parallel requests reading this same snapshot must not both slip past the lockout).
    const preState = (await ref.get()).data() as ThrottleState | undefined;
    if (isLocked(preState, Date.now())) {
      // the uid is not loaded yet: look it up (inside the counter's own 1 s), so a locked attempt
      // counts under the same account as one that is not. A failed lookup counts by IP only.
      void countAttemptAfter(async () => {
        try {
          const found = await findUserByLoginId(tenantId, loginId);
          return { kind: 'loginFailed', account: found?.uid ?? unknownAccountOf(tenantId, loginId), known: !!found, ip, loginName: loginId };
        } catch (error) {
          logger.warn(`${CF_NAME}: user lookup for the attempt counter failed (${errorCode(error)})`);
          return { kind: 'loginFailed', account: '', known: false, ip, loginName: '' };
        }
      });
      return fail('resource-exhausted');
    }

    const user = await findUserByLoginId(tenantId, loginId);
    // Beside the password check and awaited whatever that says: the time must not depend on the password. Never rejects.
    const userAgent = String(request.rawRequest.headers['user-agent'] ?? '');
    const signIn = user && { uid: user.uid, ip, userAgent, method: 'loginId', user: user.data };
    const deciding = signIn && decideSignInBlock(signIn);
    let outcome: 'ok' | 'invalid' | 'throttled' | 'error' = 'invalid';
    if (user) {
      const knownStarted = Date.now();
      try {
        const email = (await getAuth().getUser(user.uid)).email ?? '';
        // Header names arrive lower-cased on request.rawRequest (Express/Connect convention) — see
        // apps/functions/src/forms/index.ts for the same accessor pattern.
        const appCheckToken = (request.rawRequest.headers['x-firebase-appcheck'] as string | undefined) ?? '';
        outcome = email ? await verifyPassword(email, password, appCheckToken, await tenantAppDomain(tenantId)) : 'invalid';
      } catch (error) {
        // A known-user account hitting ANY unexpected throw here (Auth lookup, missing appDomain,
        // a network failure on the identitytoolkit fetch) must not surface as functions/internal —
        // that would be a wrong-password/unknown-Benutzername existence oracle (fix round 1 #2).
        outcome = 'error';
        logger.error(`${CF_NAME}: known-user check failed unexpectedly — check the IDENTITY_TOOLKIT_APIKEY secret and App Check forwarding`, {
          tenantId, uid: user.uid, code: errorCode(error),
        });
      }
      // No PII — just enough to check the 900 ms floor in production (fix round 1 #4c).
      logger.info(`${CF_NAME}: known-user check took ${Date.now() - knownStarted}ms (${tenantId})`);
    }

    const block = await deciding;
    if (block) answerAt = Math.max(started + BLOCKED_FLOOR_MS, Date.now() + BLOCK_RECORD_MS);
    const blockedWithRightPassword = !!block && outcome === 'ok';
    // beside the throttle and the floor, which leave it the time it needs; never rejects
    if (signIn && block && blockedWithRightPassword) void recordBlocked(signIn, block);

    if (outcome === 'ok' && user && !block) {
      await ref.delete();
      logger.info(`${CF_NAME}: users/${user.uid} signed in by Benutzername (${tenantId})`);
      const token = await signInToken(user.uid, 'password');
      await atMost(RECORD_SIGN_IN_MS, recordSignIn({
        uid: user.uid, method: 'loginId', at: new Date().toISOString(), ip, userAgent,
      }));
      return { token };
    }

    if (outcome === 'error') {
      // A misconfiguration (bad key, broken App Check forwarding, a network blip) must not count
      // against the member's own lockout counter (fix round 1 #4b) — still answered generically
      // via fail(), since only an existing account can ever reach 'error'.
      return fail('unauthenticated');
    }

    // 'invalid' (wrong password, or no user found at all) and 'throttled' (Firebase's OWN
    // per-account rate limit — only reachable for a real account, so answering resource-exhausted
    // here would itself be an existence oracle, fix round 1 #4a) both count as one of our failures
    // and both answer unauthenticated unless OUR OWN counter is what locks. A blocked sign-in with the right
    // password goes the same way, or the missing lock would tell that the password was right. Only the sweep
    // does not count it: no password was wrong, and the event `blockedSignIn` reports it already.
    if (!blockedWithRightPassword) countFailed(user);
    let locked: boolean;
    try {
      locked = await getFirestore().runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const current = snap.data() as ThrottleState | undefined;
        const next = afterFailure(current, Date.now());
        tx.set(ref, { ...next, expireAt: Timestamp.fromMillis(Date.now() + 24 * 3600_000) });
        // afterFailure leaves an already-active lock's lockedUntil untouched (fix round 2 #1), so
        // this is true both right after we just tripped the lock AND when the state we read was
        // already locked — exactly the "locked either already or after this failure" the ruling asks for.
        return next.lockedUntil > 0;
      });
    } catch (error) {
      // Contention (retries exhausted) or a Firestore error must not escape as functions/internal
      // and must not skip the timing floor (fix round 2 #2) — fall back to the generic answer.
      logger.error(`${CF_NAME}: failure-counter transaction failed — answering generically without updating the counter`, {
        tenantId, code: errorCode(error),
      });
      return fail('unauthenticated');
    }
    return fail(locked ? 'resource-exhausted' : 'unauthenticated');
  },
);
