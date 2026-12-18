// Who wrote a document, from the auth context of a Firestore trigger (spec 1.228).
import { hash16 } from './counters';
import { MAX_ID } from './limits';

/** Writer types that are never an end user (exit-settlement.trigger.ts writerCheck, fail closed). */
export const NON_USER_AUTH_TYPES: readonly string[] = ['service_account', 'system', 'api_key', 'unauthenticated', 'user'];

/** `<authType>:<authId>`, an email-shaped id (a service account) hashed; just the type without an id. Pure. */
export function nonUserWriter(authType: string, authId: string | undefined): string {
  const type = authType || 'unknown';
  const id = authId ?? '';
  if (!id) return type;
  return `${type}:${id.includes('@') ? hash16(id) : id}`.slice(0, MAX_ID);
}

/**
 * Who wrote: an end user by uid (any authType not on NON_USER_AUTH_TYPES, e.g. 'app_user' or 'unknown', with
 * an id that is not an email), anything else as `nonUserWriter`. Pure.
 */
export function writerOf(authType: string, authId: string | undefined): { writer: string; isUser: boolean } {
  const id = authId ?? '';
  if (id && !id.includes('@') && !NON_USER_AUTH_TYPES.includes(authType)) return { writer: id.slice(0, MAX_ID), isUser: true };
  return { writer: nonUserWriter(authType, authId), isUser: false };
}
