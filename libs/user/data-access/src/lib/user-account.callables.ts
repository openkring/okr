import { connectFunctionsEmulator, getFunctions, httpsCallable } from 'firebase/functions';

import { FirebaseUserModel, Roles } from '@okr/shared-models';
import { isAuthUserNotFound } from '@okr/user-util';
import { activeFirebaseApp } from '@okr/shared-config';

/*
 * The account callables behind the «Benutzer & Zugänge» row actions (spec 1.101 phase 4). Moved
 * here from the former AOC pages «User Accounts» / «Berechtigungen» (and @okr/aoc-util) with
 * their payloads unchanged; every one of them is admin-only on the server.
 *
 * setPassword, updateFirebaseUser (another email), setLoginId, swapLoginEmail, createCustomToken and setUserRoles (a new
 * sensitive role) can answer `reauth-required` (spec 1.228): call them through `StepUpRunner.run` (@okr/auth-feature).
 */

function functions(useEmulators = false) {
  const fns = getFunctions(activeFirebaseApp(), 'europe-west6');
  if (useEmulators) connectFunctionsEmulator(fns, 'localhost', 5001);
  return fns;
}

function callable<Req, Res>(name: string, useEmulators = false) {
  return httpsCallable<Req, Res>(functions(useEmulators), name);
}

/** One `authAdmin` router op (3.41): the old callable name travels as `op`, payload and result stay as they were. */
function authAdminOp<Req, Res>(op: string, useEmulators = false) {
  const fn = callable<Req & { op: string }, Res>('authAdmin', useEmulators);
  return (data: Req) => fn({ op, ...data });
}

/** One `matrixUser` router op (3.41): the old callable name travels as `op`, payload and result stay as they were. */
function matrixUserOp<Req, Res>(op: string, useEmulators = false) {
  const fn = callable<Req & { op: string }, Res>('matrixUser', useEmulators);
  return (data: Req) => fn({ ...data, op });
}

/** The Firebase error code of a failed callable, without the 'functions/' prefix. */
export function callableErrorCode(ex: unknown): string {
  return String((ex as { code?: string })?.code ?? '').replace(/^functions\//, '');
}

/** What syncPersonAccount({ action: 'open' }) hands back — openAccount's result (spec 1.71 §5.3). */
export type OpenAccountResponse = {
  ok: boolean;
  outcome?: 'created' | 'createdWithLoginId' | 'exists' | 'noEmail' | 'noPerson';
  uid?: string;
  loginEmail?: string;
  loginId?: string;
};

/**
 * Opens the account through the openAccount Cloud Function (spec 1.71 §5.3) — the one code path
 * that knows the shared-email rule. Creating the Auth identity and the users doc on the client
 * would attach a child's person to the parent's uid when both share one email.
 */
export async function openPersonAccount(personKey: string, tenantId: string): Promise<OpenAccountResponse> {
  const { data } = await authAdminOp<{ personKey: string; tenantId: string; action: 'open' }, OpenAccountResponse>('syncPersonAccount')(
    { personKey, tenantId, action: 'open' });
  return data;
}

/** Deletes a Firebase Auth login (the users doc is not touched). */
export async function deleteFirebaseAuthUser(uid: string): Promise<void> {
  await authAdminOp<{ uid: string }, void>('deleteFirebaseAuthUser')({ uid });
}

/** Sets the Benutzername (spec 1.71 §3); rejects with 'already-exists' when it is taken. */
export async function setLoginId(uid: string, loginId: string): Promise<string> {
  const { data } = await authAdminOp<{ uid: string; loginId: string }, { loginId: string }>('setLoginId')({ uid, loginId });
  return data.loginId;
}

/** The swap (spec 1.71 §6b): the holder hands its login email to the newcomer and gets a Benutzername. */
export async function swapLoginEmail(holderUid: string, newcomerUid: string): Promise<string> {
  const { data } = await authAdminOp<{ holderUid: string; newcomerUid: string }, { holderLoginId: string }>('swapLoginEmail')({ holderUid, newcomerUid });
  return data.holderLoginId;
}

/** Sets a password without a reset mail (the admin then knows it — avoid where possible). */
export async function setPassword(uid: string, password: string, useEmulators = false): Promise<true> {
  await authAdminOp<{ uid: string; password: string }, unknown>('setPassword', useEmulators)({ uid, password });
  return true;
}

/**
 * Replaces the roles of a user (spec 1.228). The only way to grant or take away admin, privileged, treasurer or auditor:
 * the rules refuse a client write of these.
 */
export async function setUserRoles(uid: string, roles: Roles): Promise<true> {
  await authAdminOp<{ uid: string; roles: Roles }, { ok: true }>('setUserRoles')({ uid, roles });
  return true;
}

/**
 * The Firebase login of a uid (limited fields), or undefined when there is none. Any other failure
 * (permission, network, server) throws, like the other wrappers, so the caller can say so.
 */
export async function getFirebaseUser(uid: string): Promise<FirebaseUserModel | undefined> {
  let fbUser: FirebaseUserModel;
  try {
    fbUser = (await authAdminOp<{ uid: string }, FirebaseUserModel>('getFirebaseUser')({ uid })).data;
  } catch (ex) {
    if (isAuthUserNotFound(ex)) return undefined;
    throw ex;
  }
  // the admin SDK returns null for unset fields; the form validations reject null
  if (!fbUser.email) fbUser.email = '';
  if (!fbUser.displayName) fbUser.displayName = '';
  if (!fbUser.phone) fbUser.phone = '';
  if (!fbUser.photoUrl) fbUser.photoUrl = '';
  return fbUser;
}

/**
 * Saves a Firebase login as is (it must be complete); the callable's message carries the reason on failure.
 * Never changes `fbUser`: the editor may still be open on it.
 */
export async function updateFirebaseUser(fbUser: FirebaseUserModel, useEmulators = false): Promise<true> {
  const payload: FirebaseUserModel = { ...fbUser, phone: fbUser.phone || undefined, photoUrl: fbUser.photoUrl || undefined };
  await authAdminOp<FirebaseUserModel, unknown>('updateFirebaseUser', useEmulators)(payload);
  return true;
}

/** A custom token to sign in as `uid` (impersonation). */
export async function createCustomToken(uid: string, useEmulators = false): Promise<string> {
  const result = await authAdminOp<{ uid: string }, { success: boolean; token: string }>('createCustomToken', useEmulators)({ uid });
  return result.data.token;
}

/** Creates (or confirms) the person's Matrix account. */
export async function provisionMatrixUser(personKey: string): Promise<string> {
  const result = await matrixUserOp<{ personKey: string }, { matrixUserId: string; provisioned: boolean }>('provisionMatrixUser')({ personKey });
  return result.data.matrixUserId;
}

/**
 * A password: the given one, or a 12 char cryptographically secure random string when empty
 * (Web Crypto, not Math.random — CodeQL js/insecure-randomness).
 */
export function generatePassword(password?: string): string {
  if (password && password.length > 0) return password;
  const charset = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let result = '';
  for (let i = 0; i < bytes.length; i++) result += charset[bytes[i] % charset.length];
  return result;
}
