/**
 * Why a sign-in attempt failed.
 *
 * The login toast used to say the same sentence — "check your email and password" — for a
 * locked account, a typo in the address, a rate limit and an offline phone alike. A member
 * who is rate-limited then keeps retrying, which is exactly what extends the lockout
 * (observed on SCS-A8's device: six identical invalid-credential failures in a row).
 */
export type LoginFailure =
  | 'wrongCredentials'  // auth/invalid-credential | auth/wrong-password | auth/user-not-found
  | 'invalidEmail'      // auth/invalid-email
  | 'disabled'          // auth/user-disabled
  | 'tooManyAttempts'   // auth/too-many-requests
  | 'network'           // auth/network-request-failed
  | 'blocked'           // auth/internal-error from our blocking function beforeSignIn (spec 1.228)
  | 'wrongTenant'       // okr/wrong-tenant: the right password, but the login belongs to another tenant's app
  | 'unknown';

/**
 * The code AuthService throws when a sign-in succeeded with a login of another tenant (2026-12-22): Firebase Auth
 * accepts it in every app, but the rules deny every read of this tenant to it. AuthService signs it out again.
 */
export const WRONG_TENANT_LOGIN = 'okr/wrong-tenant';

/**
 * What tells a refusal of beforeSignIn from any other auth/internal-error: the text it throws. The Firebase SDK puts the
 * answer of the function into the message but cuts off the server's own code in front of it; both are accepted.
 */
const BLOCKED = /sign-in-blocked|BLOCKING_FUNCTION_ERROR_RESPONSE/;

/**
 * Map a Firebase Auth rejection from signInWithEmailAndPassword/signInWithCustomToken onto a
 * LoginFailure. Reads `code` defensively — an offline device can reject with something that
 * is not a FirebaseError at all, and an unrecognised shape must still yield a usable message.
 *
 * Note that Firebase deliberately collapses "no such user" and "wrong password" into
 * auth/invalid-credential (email-enumeration protection). We keep that collapse: telling a
 * visitor which half was wrong would hand them a membership-list oracle.
 */
export function toLoginFailure(ex: unknown): LoginFailure {
  const code = typeof ex === 'object' && ex !== null && 'code' in ex ? String((ex as { code: unknown }).code) : '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':          return 'wrongCredentials';
    case 'auth/invalid-email':           return 'invalidEmail';
    case 'auth/user-disabled':           return 'disabled';
    case 'auth/too-many-requests':       return 'tooManyAttempts';
    case 'auth/network-request-failed':  return 'network';
    case 'auth/internal-error':          return BLOCKED.test(String((ex as { message?: unknown }).message ?? '')) ? 'blocked' : 'unknown';
    // The Benutzername callable (loginWithLoginId, spec 1.71 §5.1) answers with its own
    // HttpsError codes — it never throws a Firebase Auth `auth/*` error.
    case 'functions/unauthenticated':    return 'wrongCredentials';
    case 'functions/resource-exhausted': return 'tooManyAttempts';
    case 'functions/unavailable':        return 'network';
    case WRONG_TENANT_LOGIN:             return 'wrongTenant';
    default:                             return 'unknown';
  }
}
