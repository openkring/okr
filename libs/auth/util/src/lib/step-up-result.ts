import { passkeyErrorKind } from './passkey-error';

/**
 * Step-up (spec 1.228, Plan F): a sensitive server call may refuse a sign-in older than 5 minutes; the person then
 * confirms with password or passkey. These helpers read the answers of the server.
 */
const read = (err: unknown, key: 'code' | 'message'): string => {
  const value = typeof err === 'object' && err !== null ? (err as Record<string, unknown>)[key] : undefined;
  return typeof value === 'string' ? value : '';
};

/**
 * Whether the server asks the person to confirm. The message counts too: `no-passkey` and `no-email` come with the
 * same code.
 */
export function isReauthRequired(error: unknown): boolean {
  return read(error, 'code') === 'functions/failed-precondition' && read(error, 'message') === 'reauth-required';
}

/** Why a confirmation did not work. */
export type StepUpFailure =
  | 'wrong'      // the server refused the password or passkey
  | 'tooMany'    // 5 failures within 15 minutes, or Firebase's own throttle
  | 'network'
  | 'noEmail'    // the account has no email, so no password can be checked
  | 'noPasskey'  // the account has no passkey for this host
  | 'notSelf'    // an admin acting as the person, or a foreign app
  | 'cancelled'  // the passkey prompt was closed
  | 'error';

export function toStepUpFailure(error: unknown): StepUpFailure {
  if (passkeyErrorKind(error) === 'cancelled') return 'cancelled';
  switch (read(error, 'code')) {
    // a rejected App Check or ID token has the same code: only our own refusal says something about the password
    case 'functions/unauthenticated':    return read(error, 'message') === 'step-up-failed' ? 'wrong' : 'error';
    case 'functions/resource-exhausted':
    case 'auth/too-many-requests':       return 'tooMany';
    case 'functions/unavailable':
    case 'functions/deadline-exceeded':
    case 'functions/internal':           // what a callable rejects with when no answer arrived (offline)
    case 'auth/network-request-failed':  return 'network';
    case 'functions/permission-denied':  return 'notSelf';
    case 'functions/failed-precondition': {
      const message = read(error, 'message');
      return message === 'no-email' ? 'noEmail' : message === 'no-passkey' ? 'noPasskey' : 'error';
    }
    default: return 'error';
  }
}

/** The uid a Firebase custom token signs in; undefined when it cannot be read. The signature is not checked. */
export function uidOfCustomToken(token: string): string | undefined {
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as { uid?: unknown };
    return typeof payload.uid === 'string' ? payload.uid : undefined;
  } catch {
    return undefined;
  }
}
