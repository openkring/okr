/* eslint-disable @typescript-eslint/no-explicit-any */
import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getAuth, UserRecord } from 'firebase-admin/auth';
import { getStorage } from 'firebase-admin/storage';
import { DocumentData, getFirestore } from 'firebase-admin/firestore';
import { checkAppCheckToken, checkAuthentication, checkStringField, chunk, getCallerContext, getCallerTenantId, isOperatorUserData, isSoleTenantUserData, mayDeleteAuthUser } from '@okr/shared-util-functions';
import { EmailLayoutChoice, PasskeyCollection } from '@okr/shared-models';
import { isSyntheticLoginEmail, isValidLoginId, normalizeLoginIdInput } from '@okr/user-util';
import { errorCode, safeErrorCode } from '../_shared/error-code';
import { effectiveSender, getAppEmailConfig, getEmailProvider } from './email-templates';
import { EmailAttachment, sendEmailViaProvider } from './email-transport';
import { findUserByLoginId } from './login-id';
import { withinBudget } from '../security/activity-check';
import { countAttempt, countAttemptAfter, unknownAccountOf } from '../security/counters';
import { clientIpOf } from '../security/geo';
import { loginTenantBadges, loginTenantsOf } from './login-tenants';
import { dropLoginLinks, linkedLoginTenants } from './tenant-handoff';
import { readBadgeSums } from '../badge/ledger';
import { loadTenantUser, restoreAuthEmail, withIndex } from './tenant-user';
import { composeBody, EmailTemplateError, renderPasswordResetEmail } from '../email/render-email';
import { asLayoutChoice } from '../email/render-email.logic';
import { reportToSentry } from '../srv/sentry';
import { checkAdminLogged, logAdminAction } from './admin-log';
import { privateBucket } from '../_storage/private-bucket';

import { onSecureCall } from '../_shared/secure-call';
import { requireFreshSignIn } from '../_shared/step-up';
/** Storage prefixes that `generateDocument` writes generated documents to. */
const ALLOWED_ATTACHMENT_PREFIXES = ['generated-docs/', 'generated-docs-ephemeral/'];

/** Max size of an inline (base64) attachment after decoding. */
const MAX_INLINE_ATTACHMENT_BYTES = 8 * 1024 * 1024;

/**
 * An attachment is either a reference to a generated document in Storage (server-fetched), or an
 * inline base64 payload (e.g. a file the user picked from their device in the email composer).
 */
export type AttachmentRef =
  | { storagePath: string; filename?: string }
  | { filename: string; contentBase64: string; contentType?: string }
  /** a Versand file in the private bucket (spec 1.145 §10), honoured only under `privatePrefix` */
  | { privatePath: string; filename: string; contentType?: string };

/** Infer a content type from a storage path extension (attachments are PDFs in practice). */
function contentTypeFromPath(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'pdf':  return 'application/pdf';
    case 'docx': return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    case 'html': return 'text/html';
    default:     return 'application/octet-stream';
  }
}

/**
 * Resolve attachment references ({ storagePath, filename }) into in-memory EmailAttachments by
 * downloading them from the default Storage bucket via the Admin SDK. Paths are validated against an
 * allow-list so the callable cannot be coerced into reading arbitrary Storage objects.
 */
export async function resolveAttachments(
  refs: AttachmentRef[] | undefined,
  cfName: string,
  /** where private-bucket refs may point, e.g. `mailings/<tenantId>/`; '' refuses them all */
  privatePrefix = '',
  /** set: a generated document must belong to this tenant (`generated-docs[-ephemeral]/<tenantId>/…`) */
  tenantId = '',
): Promise<EmailAttachment[]> {
  if (!refs?.length) return [];
  const bucket = getStorage().bucket();
  const resolved: EmailAttachment[] = [];
  for (const ref of refs) {
    // Inline base64 attachment (user-picked file) — no Storage involved.
    if ('contentBase64' in ref) {
      const content = Buffer.from(ref.contentBase64, 'base64');
      if (content.length > MAX_INLINE_ATTACHMENT_BYTES) {
        throw new HttpsError('invalid-argument', `${cfName}: attachment too large: ${ref.filename}`);
      }
      resolved.push({
        filename: ref.filename || 'attachment',
        content,
        contentType: ref.contentType || 'application/octet-stream',
      });
      continue;
    }
    // Private-bucket file of a Versand — only below the prefix the caller vouches for (its tenant).
    if ('privatePath' in ref) {
      const path = ref.privatePath ?? '';
      if (!privatePrefix || !path.startsWith(privatePrefix) || path.includes('..')) {
        throw new HttpsError('invalid-argument', `${cfName}: attachment path not allowed: ${path}`);
      }
      const [content] = await privateBucket().file(path).download();
      resolved.push({ filename: ref.filename || 'attachment', content, contentType: ref.contentType || 'application/octet-stream' });
      continue;
    }
    // Storage reference — validate against the allow-list and download via the Admin SDK.
    const path = ref.storagePath ?? '';
    const isAllowed = ALLOWED_ATTACHMENT_PREFIXES.some(p => path.startsWith(tenantId ? `${p}${tenantId}/` : p));
    if (!isAllowed || path.includes('..')) {
      throw new HttpsError('invalid-argument', `${cfName}: attachment path not allowed: ${path}`);
    }
    const [content] = await bucket.file(path).download();
    resolved.push({
      filename: ref.filename || path.split('/').pop() || 'document.pdf',
      content,
      contentType: contentTypeFromPath(path),
    });
  }
  return resolved;
}

// onCall methods are automatically POST requests, so we don't need to check the method.

/**
 * Creates a custom token for an existing user.
 * The custom token can be used by admin users on the client side to login as this user (impersonate).
 * @param: uid the firebase user id of the user to impersonate
 * @return: the custom token of the given user
 */
export async function handleCreateCustomToken(request: CallableRequest<any>) {
  const CF_NAME = 'createCustomToken';
  logger.info(`${CF_NAME}: Processing request`, {
    uid: request.data.uid,
    authUid: request.auth?.uid,
    appCheck: !!request.app,
    serviceAccount: process.env.GOOGLE_APPLICATION_CREDENTIALS || 'default',
  });

  checkAppCheckToken(request as any, CF_NAME);
  checkAuthentication(request as any, CF_NAME);
  await checkAdminLogged(request, { action: 'impersonate', functionName: CF_NAME });
  checkStringField(request as any, CF_NAME, 'uid');
  const caller = await getCallerContext(request as any, CF_NAME);
  if (!caller.isOperator) {
    // only logins of the caller's own tenant, and never an operator login
    const target = await loadTenantUser(request.data.uid, caller.tenantId);
    if (isOperatorUserData(target.data())) {
      logger.warn(`${CF_NAME}: refused, target ${request.data.uid} is an operator login`);
      throw new HttpsError('permission-denied', 'Dieses Benutzerkonto kannst du nicht übernehmen.');
    }
  }
  await requireFreshSignIn(request, CF_NAME);

  let _customToken: string;
  try {
    logger.info(`${CF_NAME}: user ${request.auth?.uid} (tenant ${caller.tenantId}) wants custom token of user ${request.data.uid}`);
    // `impersonatedBy` marks the session, so it can never add a passkey to the member's account (spec 1.120)
    _customToken = await getAuth().createCustomToken(request.data.uid, { impersonatedBy: request.auth?.uid ?? 'unknown' });
    // Do NOT log the token itself — a custom token can be exchanged for a full
    // session of the impersonated user (H-4). Log only the target uid.
    logger.info(`${CF_NAME}: custom token created successfully for uid ${request.data.uid}`);
  } catch (error: any) {
    console.error(`${CF_NAME}: ERROR: `, error);
    throw new HttpsError('internal', `Could not create custom token: ${error.message}`);
  }
  // T1 (spec 1.228 §4.7): the target uid only, never the token
  await logAdminAction(request, { action: 'impersonate', functionName: CF_NAME, tenantId: caller.tenantId, targetUid: request.data.uid });
  return { success: true, token: _customToken };
}
export const createCustomToken = onSecureCall('createCustomToken', { region: 'europe-west6', enforceAppCheck: true }, handleCreateCustomToken);

/**
 * Create a new firebase user.
 * @param email the login email of the new user
 * @param password the password of the new user
 * @param displayName the display name fo the new user
 */
export async function handleCreateFirebaseUser(request: CallableRequest<any>) {
  const CF_NAME = 'createFirebaseUser';
  // Do NOT log email/password/displayName — PII + credential (privacy inventory §7.1).
  logger.info(`${CF_NAME}: Processing request`, {
    authUid: request.auth?.uid,
    appCheck: !!request.app,
    serviceAccount: process.env.GOOGLE_APPLICATION_CREDENTIALS || 'default',
  });

  checkAppCheckToken(request as any, CF_NAME);
  checkAuthentication(request as any, CF_NAME);
  await checkAdminLogged(request, { action: 'createLogin', functionName: CF_NAME, targetUid: '' });
  // a `…@login.<domain>` address belongs to a Benutzername account; only openAccount hands those out
  if (isSyntheticLoginEmail(request.data?.email)) {
    logger.warn(`${CF_NAME}: refused a Benutzername login address`);
    throw new HttpsError('failed-precondition', 'Eine Benutzername-Adresse vergibt nur die Konto-Eröffnung.');
  }

  let uid: string;
  try {
    const userRecord = await getAuth().createUser({
      email: request.data.email,
      password: request.data.password,
      displayName: request.data.displayName,
    });
    uid = userRecord.uid;
    console.log(`${CF_NAME}: OK`);
  } catch (error: any) {
    console.error(`${CF_NAME}: ERROR: `, error);
    throw new HttpsError('internal', `Failed to create user: ${error.message}`);
  }
  // an initial password set by the admin counts as setting a credential (T2); the password itself is never logged
  const initialPassword = typeof request.data?.password === 'string' && request.data.password !== '';
  await logAdminAction(request, { action: 'createLogin', functionName: CF_NAME, targetUid: uid, initialPassword });
  return { uid };
}
export const createFirebaseUser = onSecureCall('createFirebaseUser', { region: 'europe-west6', enforceAppCheck: true }, handleCreateFirebaseUser);

/**
 * Lookup a firebase user by its loginEmail and return its uid.
 * @param: email the login email of the user to lookup
 * @return: the firebase uid of the user with the given email
 */
export async function handleGetUidByEmail(request: CallableRequest<any>) {
  const CF_NAME = 'getUidByEmail';
  // Do NOT log the looked-up email — PII (privacy inventory §7.2).
  logger.info(`${CF_NAME}: Processing request`, {
    authUid: request.auth?.uid,
    appCheck: !!request.app,
    serviceAccount: process.env.GOOGLE_APPLICATION_CREDENTIALS || 'default',
  });
  checkAppCheckToken(request as any, CF_NAME);
  checkAuthentication(request as any, CF_NAME);
  await checkAdminLogged(request, { action: 'listUsers', functionName: CF_NAME, targetUid: '' });
  checkStringField(request as any, CF_NAME, 'email');
  const caller = await getCallerContext(request as any, CF_NAME);

  let uid: string;
  try {
    const user = await getAuth().getUserByEmail(request.data.email);
    if (!caller.isOperator) {
      const doc = await getFirestore().collection('users').doc(user.uid).get();
      if (!doc.exists || !isSoleTenantUserData(doc.data(), caller.tenantId)) {
        // answer exactly like an unknown email (same error path as getUserByEmail not-found)
        throw new Error('There is no user record corresponding to the provided identifier.');
      }
    }
    console.log('getUidByEmail: OK');
    uid = user.uid;
  } catch (error: any) {
    console.error('getUidByEmail: ERROR: ', error);
    throw new HttpsError('internal', `Failed to get the uid: ${error.message}`);
  }
  await logAdminAction(request, { action: 'listUsers', functionName: CF_NAME, tenantId: caller.tenantId, targetUid: uid });
  return { uid };
}
export const getUidByEmail = onSecureCall('getUidByEmail', { region: 'europe-west6', enforceAppCheck: true }, handleGetUidByEmail);

/**
 * Lookup a firebase user by its uid.
 * @param: uid the firebase user id to lookup
 * @return: limited user data to avoid exposing sensitive fields
 */
export async function handleGetFirebaseUser(request: CallableRequest<any>) {
  const CF_NAME = 'getFirebaseUser';
  logger.info(`${CF_NAME}: Processing request`, {
    uid: request.data.uid,
    authUid: request.auth?.uid,
    appCheck: !!request.app,
    serviceAccount: process.env.GOOGLE_APPLICATION_CREDENTIALS || 'default',
  });
  checkAppCheckToken(request as any, CF_NAME);
  checkAuthentication(request as any, CF_NAME);
  await checkAdminLogged(request, { action: 'listUsers', functionName: CF_NAME });
  checkStringField(request as any, CF_NAME, 'uid');
  const caller = await getCallerContext(request as any, CF_NAME);
  if (!caller.isOperator) {
    await loadTenantUser(request.data.uid, caller.tenantId);
  }

  let user: UserRecord;
  try {
    user = await getAuth().getUser(request.data.uid);
    console.log(`${CF_NAME}: OK`);
  } catch (error: any) {
    if (error?.code === 'auth/user-not-found') {
      throw new HttpsError('not-found', 'Dieses Benutzerkonto gibt es nicht.');
    }
    console.error(`${CF_NAME}: ERROR: `, error);
    throw new HttpsError('internal', `Failed to get the firebase user: ${error.message}`);
  }
  await logAdminAction(request, { action: 'listUsers', functionName: CF_NAME, tenantId: caller.tenantId, targetUid: user.uid });
  return {
    uid: user.uid,
    email: user.email,
    displayName: user.displayName,
    emailVerified: user.emailVerified,
    disabled: user.disabled,
    phone: user.phoneNumber,
    photoUrl: user.photoURL,
  };
  // tbd: customClaims, multiFactor
}
export const getFirebaseUser = onSecureCall('getFirebaseUser', { region: 'europe-west6', enforceAppCheck: true }, handleGetFirebaseUser);

/**
 * Change the password to a given value.
 * @param uid firebase user id of the user to set its password for
 * @param password the new password
 */
export async function handleSetPassword(request: CallableRequest<any>) {
  const CF_NAME = 'setPassword';
  // Do NOT log the password — credential in plaintext (privacy inventory §7.1).
  logger.info(`${CF_NAME}: Processing request`, {
    uid: request.data.uid,
    authUid: request.auth?.uid,
    appCheck: !!request.app,
    serviceAccount: process.env.GOOGLE_APPLICATION_CREDENTIALS || 'default',
  });
  checkAppCheckToken(request as any, CF_NAME);
  checkAuthentication(request as any, CF_NAME);
  await checkAdminLogged(request, { action: 'setPassword', functionName: CF_NAME });
  checkStringField(request as any, CF_NAME, 'uid');
  checkStringField(request as any, CF_NAME, 'password');
  // only an account of the caller's own tenant — an admin elsewhere must not take it over
  const tenantId = await getCallerTenantId(request as any, CF_NAME);
  await loadTenantUser(request.data.uid, tenantId);
  await requireFreshSignIn(request, CF_NAME);
  try {
    await getAuth().updateUser(request.data.uid, { password: request.data.password });
    console.log(`${CF_NAME}: OK`);
    // a password the admin knows proves nothing about the person: the login's app-switch links end
    await dropLoginLinks(request.data.uid);
  } catch (error: any) {
    console.error(`${CF_NAME}: ERROR: `, error);
    throw new HttpsError('internal', `Failed to set the password: ${error.message}`);
  }
  // T2 (spec 1.228 §4.7): the target uid only, never the password
  await logAdminAction(request, { action: 'setPassword', functionName: CF_NAME, tenantId, targetUid: request.data.uid });
}
export const setPassword = onSecureCall('setPassword', { region: 'europe-west6', enforceAppCheck: true }, handleSetPassword);

/**
 * True when an admin edit would change the Auth email of a Benutzername account, or turn a real
 * account into one (spec 1.71 §3/§6b). The synthetic address is derived from the Benutzername and
 * kept in step with users/{uid}.loginEmail; only setLoginId and swapLoginEmail may move it. An edit
 * that leaves the email as it is (e.g. disabling the account) is fine.
 */
export function isBlockedSyntheticEmailChange(currentEmail: string | undefined, newEmail: string | undefined): boolean {
  const current = (currentEmail ?? '').trim().toLowerCase();
  const next = (newEmail ?? '').trim().toLowerCase();
  if (current === next) return false;
  return isSyntheticLoginEmail(current) || isSyntheticLoginEmail(next);
}

/**
 * Change attributes of an existing firebase user.
 * @param uid firebase user id of the user to change
 * @param email the new login email
 * @param displayName the new display name
 * @param emailVerified true, if the email was verified
 * @param disabled true if the account is disabled
 * @param phone the new phone number
 * @param photoUrl the new url to the picture of the user
 */
export async function handleUpdateFirebaseUser(request: CallableRequest<any>) {
  const CF_NAME = 'updateFirebaseUser';
  // Do NOT log email/displayName/phone/photoUrl — PII (privacy inventory §7.2).
  logger.info(CF_NAME + ': Processing request', {
    uid: request.data.uid,
    emailVerified: request.data.emailVerified,
    disabled: request.data.disabled,
    authUid: request.auth?.uid,
    appCheck: !!request.app,
    serviceAccount: process.env.GOOGLE_APPLICATION_CREDENTIALS || 'default',
  });
  checkAppCheckToken(request as any, CF_NAME);
  checkAuthentication(request as any, CF_NAME);
  await checkAdminLogged(request, { action: 'updateLogin', functionName: CF_NAME });
  checkStringField(request as any, CF_NAME, 'uid');
  checkStringField(request as any, CF_NAME, 'email');
  // only an account of the caller's own tenant — an admin elsewhere must not take it over
  const tenantId = await getCallerTenantId(request as any, CF_NAME);
  const userSnap = await loadTenantUser(request.data.uid, tenantId);
  let currentEmail: string | undefined;
  try {
    currentEmail = (await getAuth().getUser(request.data.uid)).email;
  } catch (error: any) {
    if (error?.code === 'auth/user-not-found') {
      logger.warn(CF_NAME + ': unknown uid', { uid: request.data.uid });
      throw new HttpsError('not-found', 'Dieses Benutzerkonto gibt es nicht.');
    }
    console.error(CF_NAME + ': ERROR: ', error);
    throw new HttpsError('internal', `Failed to read the firebase user: ${error.message}`);
  }
  if (isBlockedSyntheticEmailChange(currentEmail, request.data.email)) {
    logger.warn(CF_NAME + ': refused an email change on a Benutzername account', { uid: request.data.uid });
    throw new HttpsError('failed-precondition', 'Die Anmelde-Adresse eines Benutzername-Kontos ändert sich nur über «Benutzername ändern» oder «E-Mail tauschen».');
  }
  if (isLoginEmailChange(currentEmail, request.data.email)) await requireFreshSignIn(request, CF_NAME); // the email is the way into the account
  let updatedEmail: string | undefined;
  try {
    updatedEmail = (await getAuth().updateUser(request.data.uid, {
      email: request.data.email,
      displayName: request.data.displayName || undefined,
      emailVerified: request.data.emailVerified,
      disabled: request.data.disabled,
      phoneNumber: request.data.phone || undefined,
      photoURL: request.data.photoUrl || undefined,
    })).email;
    console.log(CF_NAME + ': OK');
  } catch (error: any) {
    console.error(CF_NAME + ': ERROR: ', error);
    throw new HttpsError('internal', `Failed to update the firebase user: ${error.message}`);
  }
  // users/{uid}.loginEmail is "the Auth email" and only the functions write it (the admin form shows
  // it read-only) — so it is reconciled here, index included: after an email change, and also when
  // it had drifted before. Should that write fail after an email change, the old Auth email is put
  // back, so the two never drift apart.
  const newEmail = updatedEmail ?? request.data.email;
  if (isLoginEmailChange(String(userSnap.data()?.['loginEmail'] ?? ''), newEmail)) {
    try {
      await userSnap.ref.update(withIndex(userSnap, { loginEmail: newEmail }));
    } catch (error: any) {
      logger.error(CF_NAME + ': could not carry the Auth email over to the users doc', { uid: request.data.uid, error: error?.message });
      if (currentEmail && isLoginEmailChange(currentEmail, newEmail)) await restoreAuthEmail(request.data.uid, currentEmail, CF_NAME);
      throw new HttpsError('internal', 'Die Anmelde-E-Mail konnte nicht geändert werden.');
    }
  }
  await logAdminAction(request, {
    action: 'updateLogin', functionName: CF_NAME, tenantId, targetUid: request.data.uid,
    emailChanged: isLoginEmailChange(currentEmail, newEmail),
  });
}
export const updateFirebaseUser = onSecureCall('updateFirebaseUser', { region: 'europe-west6', enforceAppCheck: true }, handleUpdateFirebaseUser);

/** True when `newEmail` is a different address than `currentEmail` (compared case-insensitively, as Firebase does). */
export function isLoginEmailChange(currentEmail: string | undefined, newEmail: string | undefined): boolean {
  const next = (newEmail ?? '').trim().toLowerCase();
  return !!next && (currentEmail ?? '').trim().toLowerCase() !== next;
}

export type FirebaseAuthUser = {
  uid: string;
  email: string | undefined;
  displayName: string | undefined;
  disabled: boolean;
  emailVerified: boolean;
  creationTime: string | undefined;
  lastSignInTime: string | undefined;
};

function toFirebaseAuthUser(u: UserRecord): FirebaseAuthUser {
  return {
    uid: u.uid,
    email: u.email,
    displayName: u.displayName,
    disabled: u.disabled,
    emailVerified: u.emailVerified,
    creationTime: u.metadata.creationTime,
    lastSignInTime: u.metadata.lastSignInTime,
  };
}

/** Firebase Auth users — all of them for the operator tenant, the caller tenant's own otherwise (spec 1.101 §6). Admin-only. */
export async function handleListFirebaseUsers(request: CallableRequest<any>): Promise<{ users: FirebaseAuthUser[] }> {
  const CF_NAME = 'listFirebaseUsers';
  checkAppCheckToken(request as any, CF_NAME);
  checkAuthentication(request as any, CF_NAME);
  await checkAdminLogged(request, { action: 'listUsers', functionName: CF_NAME, targetUid: '' });

  // spec 1.101 §6: the whole project only for the operator tenant. Every other tenant gets the
  // Auth records of ITS OWN users only — never the project-wide list (other tenants' login emails).
  const caller = await getCallerContext(request as any, CF_NAME);
  const users: FirebaseAuthUser[] = [];

  if (caller.isOperator) {
    let pageToken: string | undefined;
    do {
      const result = await getAuth().listUsers(1000, pageToken);
      users.push(...result.users.map(toFirebaseAuthUser));
      pageToken = result.pageToken;
    } while (pageToken);
  } else {
    const snap = await getFirestore().collection('users').where('tenants', 'array-contains', caller.tenantId).get();
    // getUsers takes at most 100 identifiers; a uid without a login is simply not returned.
    // Same archive rule as listBkUsers (missing isArchived = active), so every login returned has a user doc there.
    const activeIds = snap.docs.filter(d => d.data()['isArchived'] !== true).map(d => d.id);
    for (const slice of chunk(activeIds.filter(id => id.length > 0 && id.length <= 128), 100)) {
      const result = await getAuth().getUsers(slice.map(uid => ({ uid })));
      users.push(...result.users.map(toFirebaseAuthUser));
    }
  }

  logger.info(`${CF_NAME}: returned ${users.length} users for tenant ${caller.tenantId}`);
  await logAdminAction(request, { action: 'listUsers', functionName: CF_NAME, tenantId: caller.tenantId, targetUid: '' });
  return { users };
}
export const listFirebaseUsers = onSecureCall('listFirebaseUsers', { region: 'europe-west6', enforceAppCheck: true }, handleListFirebaseUsers);

/**
 * List non-archived BK user documents — of ALL tenants for the operator tenant (to tell
 * "no BK account anywhere" apart from "BK account in another tenant"), of the caller's tenant
 * otherwise (spec 1.101 §6). Admin SDK bypasses the rules. Admin-only.
 */
export async function handleListBkUsers(request: CallableRequest<any>): Promise<{ users: any[] }> {
  const CF_NAME = 'listBkUsers';
  checkAppCheckToken(request as any, CF_NAME);
  checkAuthentication(request as any, CF_NAME);
  await checkAdminLogged(request, { action: 'listUsers', functionName: CF_NAME, targetUid: '' });

  const caller = await getCallerContext(request as any, CF_NAME);
  const db = getFirestore();
  // spec 1.101 §6: all tenants only for the operator tenant. The archive filter runs in memory for
  // both branches: a missing isArchived field means active (isArchived !== true).
  const docs = (caller.isOperator
    ? (await db.collection('users').get()).docs
    : (await db.collection('users').where('tenants', 'array-contains', caller.tenantId).get()).docs
  ).filter(doc => doc.data()['isArchived'] !== true);
  const users = docs.map(doc => ({ okey: doc.id, ...doc.data() }));

  logger.info(`${CF_NAME}: returned ${users.length} users for tenant ${caller.tenantId}`);
  await logAdminAction(request, { action: 'listUsers', functionName: CF_NAME, tenantId: caller.tenantId, targetUid: '' });
  return { users };
}
export const listBkUsers = onSecureCall('listBkUsers', { region: 'europe-west6', enforceAppCheck: true }, handleListBkUsers);

/**
 * Tenants the CALLER can actually log in to.
 *
 * The app switcher must not offer a tenant the person merely *exists* in: `persons` is a shared
 * document whose `tenants[]` grows whenever data is delivered to another tenant, while a login
 * needs a `users/{uid}` document (single-tenant, doc id = Firebase uid) AND an enabled Firebase
 * Auth account. Neither question is answerable client-side — the rules deny a cross-tenant `list`
 * on /users, and Auth's `disabled` flag is not in Firestore at all.
 *
 * Self-scoped: it only ever reports on the caller's own person, so it needs no admin role.
 */
export const listMyLoginTenants = onSecureCall('listMyLoginTenants',
  {
    region: 'europe-west6',
    enforceAppCheck: true,
  },
  async (request: CallableRequest): Promise<{ tenants: string[]; badges?: Record<string, number>; linked?: string[] }> => {
    const CF_NAME = 'listMyLoginTenants';
    checkAppCheckToken(request as any, CF_NAME);
    checkAuthentication(request as any, CF_NAME);

    const uid = request.auth?.uid ?? '';
    const db = getFirestore();
    const { personKey, tenants, accounts } = await loginTenantsOf(db, uid);
    if (!personKey) {
      logger.info(`${CF_NAME}: caller ${uid} has no personKey — no switchable tenants`);
      return { tenants: [] };
    }

    logger.info(`${CF_NAME}: person ${personKey} can log in to [${tenants.join(', ')}]`);
    // The count per tenant for the switcher tiles (design 2026-12-13 §5, P3): only this person's
    // own logins. A failed ledger read costs the counts, never the list.
    let badges: Record<string, number> = {};
    try {
      badges = loginTenantBadges(accounts, await readBadgeSums(accounts.map((a) => a.uid)));
    } catch (error) {
      logger.warn(`${CF_NAME}: badge ledger read failed, no counts`, { error: String(error) });
    }
    // the tenants the switcher opens without asking for a password (linked logins, tenant-handoff.ts)
    const linked = await linkedLoginTenants(db, uid, personKey, accounts);
    return { tenants, badges, linked };
  }
);

export async function handleDeleteFirebaseAuthUser(request: CallableRequest<any>): Promise<void> {
  const CF_NAME = 'deleteFirebaseAuthUser';
  checkAppCheckToken(request as any, CF_NAME);
  checkAuthentication(request as any, CF_NAME);
  await checkAdminLogged(request, { action: 'deleteLogin', functionName: CF_NAME });
  checkStringField(request as any, CF_NAME, 'uid');
  const { uid } = request.data;
  // spec 1.101 §6: any login for the operator tenant; otherwise only a login of the caller's own,
  // single-tenant user. Without this an admin of any tenant could delete any login in the project.
  const caller = await getCallerContext(request as any, CF_NAME);
  const target = await getFirestore().collection('users').doc(uid).get();
  if (!mayDeleteAuthUser(caller, target.data())) {
    logger.error(`${CF_NAME}: tenant ${caller.tenantId} may not delete login ${uid}`);
    throw new HttpsError('permission-denied', 'Dieses Login gehört nicht zu deiner App. Du kannst es hier nicht löschen.');
  }
  await getAuth().deleteUser(uid);
  logger.info(`${CF_NAME}: deleted user ${uid}`);
  // spec 1.120 §11: a deleted login's passkeys must not outlive it. Best effort — the login is
  // already gone, and loginVerify refuses a passkey whose Auth account no longer exists.
  try {
    const keys = await getFirestore().collection(PasskeyCollection).where('uid', '==', uid).get();
    for (const slice of chunk(keys.docs, 500)) {
      const batch = getFirestore().batch();
      slice.forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
    if (keys.size > 0) logger.info(`${CF_NAME}: deleted ${keys.size} passkey(s) of user ${uid}`);
  } catch (error) {
    logger.error(`${CF_NAME}: passkeys of user ${uid} not deleted`, { error: String(error) });
  }
  // the users doc was read before the delete (T5 reads it again: it survives the Auth delete)
  await logAdminAction(request, {
    action: 'deleteLogin', functionName: CF_NAME, tenantId: caller.tenantId, targetUid: uid,
    ...(typeof target.data()?.['personKey'] === 'string' ? { targetPersonKey: target.data()?.['personKey'] } : {}),
  });
}
export const deleteFirebaseAuthUser = onSecureCall('deleteFirebaseAuthUser', { region: 'europe-west6', enforceAppCheck: true }, handleDeleteFirebaseAuthUser);

/** The caller's IP for the security counters; never throws (a request without a raw request counts as 'unknown'). */
function resetRequestIp(request: CallableRequest<unknown>): string {
  try { return clientIpOf(request.rawRequest); } catch { return 'unknown'; }
}

/**
 * Counts a reset request by email for the security sweep (spec 1.228), known account or not. The
 * lookup runs inside the counter's own 1 s, so it can neither throw nor delay the answer. Only
 * `auth/user-not-found` means an unknown address; any other lookup error counts by IP only. The caller's
 * `appId` is unchecked and stays out of the counters.
 */
function countResetByEmail(ip: string, email: string): Promise<void> {
  return countAttemptAfter(async () => {
    const base = { kind: 'resetRequested' as const, ip, loginName: '' };
    try {
      const account = await getAuth().getUserByEmail(email);
      return { ...base, account: account.uid, known: true };
    } catch (error) {
      const code = (error as { errorInfo?: { code?: string } } | null)?.errorInfo?.code ?? errorCode(error);
      if (code === 'auth/user-not-found') return { ...base, account: email.trim().toLowerCase(), known: false };
      logger.warn(`sendEmail: account lookup for the reset counter failed (${code})`);
      return { ...base, account: '', known: false };
    }
  });
}

/** Tenant-neutral marker that asks `sendEmail` for the password-reset flow. */
const PASSWORD_RESET_TEMPLATE = 'password_reset';
/** Pre-2026-08 spelling of the same marker — still sent by app versions older than 7.19.2. */
const LEGACY_PASSWORD_RESET_TEMPLATE = 'scs_password_reset';

/**
 * Plain, tenant-neutral password-reset mail — the body used when a tenant has no Mailtrap template
 * (`app-config.mailtrapPasswordResetTemplate`). Deliberately inline-styled and table-free: it has to
 * survive Outlook and Gmail without a template engine.
 * @param loginId the Benutzername, when the reset was requested by Benutzername (spec 1.71 §5.2) —
 *                shown so the mail recipient (who may not be the account holder, e.g. a child's
 *                account) knows which login the new password belongs to.
 */
function buildPasswordResetHtml(link: string, appName: string, loginId = ''): string {
  const safeName = appName.replace(/[<>&]/g, '');
  const safeLoginId = loginId.replace(/[<>&]/g, '');
  const loginIdLine = safeLoginId
    ? `<p style="margin:0 0 24px;font-size:15px;line-height:1.5;">Benutzername: <b>${safeLoginId}</b></p>`
    : '';
  return `<!DOCTYPE html><html lang="de"><body style="margin:0;padding:24px;background:#f4f4f5;font-family:Arial,Helvetica,sans-serif;color:#18181b;">
  <div style="max-width:500px;margin:0 auto;background:#ffffff;border-radius:8px;padding:32px;">
    <h1 style="margin:0 0 16px;font-size:20px;">Passwort zurücksetzen</h1>
    <p style="margin:0 0 16px;font-size:15px;line-height:1.5;">Hallo,</p>
    <p style="margin:0 0 24px;font-size:15px;line-height:1.5;">für dein ${safeName}-Konto wurde ein neues Passwort angefordert. Klicke auf den Link, um es zu setzen:</p>
    ${loginIdLine}
    <p style="margin:0 0 24px;"><a href="${link}" style="display:inline-block;padding:12px 20px;background:#3880ff;color:#ffffff;text-decoration:none;border-radius:6px;font-size:15px;">Passwort neu setzen</a></p>
    <p style="margin:0 0 24px;font-size:13px;line-height:1.5;color:#52525b;">Falls der Button nicht funktioniert, kopiere diesen Link in deinen Browser:<br><a href="${link}" style="color:#3880ff;word-break:break-all;">${link}</a></p>
    <p style="margin:0;font-size:13px;line-height:1.5;color:#52525b;">Hast du diese Zurücksetzung nicht selbst angefordert, kannst du diese E-Mail ignorieren.</p>
  </div>
</body></html>`;
}

/**
 * The recipient(s) and Benutzername for a password reset requested by Benutzername (spec 1.71 §5.2) —
 * pure decision, no Firestore/Auth calls, so it is unit-testable without mocking either. Returns
 * undefined when the reset must bail out generically (M-3 anti-enumeration): unknown Benutzername, or
 * no favourite email on file to mail the link to.
 * @param found   the Auth user matched by `findUserByLoginId`, or undefined when none matched
 * @param favEmail the person's favourite email address (may be a child's, mailed to a parent)
 */
export function resetMailFields(found: { uid: string; data: DocumentData } | undefined, favEmail: string): { resetLoginId: string; recipients: string[] } | undefined {
  if (!found || !favEmail) return undefined;
  return { resetLoginId: String(found.data['loginId'] ?? ''), recipients: [favEmail] };
}

/**
 * The envelope of a password-reset mail: exactly ONE address, the one the reset link was generated
 * for (`recipients[0]`, or the favourite email on a Benutzername reset), and never the caller's
 * `cc`/`bcc`. The reset path needs no login, so honouring caller recipients would hand the victim's
 * link to whoever put themselves in `bcc` or a second `to` entry. Extras are dropped silently, not
 * rejected: the reset path answers the same way for every input (anti-enumeration, M-3).
 * @param recipients the non-empty recipient list the link was generated for
 */
export function resetEnvelope(recipients: string[]): { to: string[]; cc: undefined; bcc: undefined } {
  return { to: recipients.slice(0, 1), cc: undefined, bcc: undefined };
}

/**
 * May the signed-in caller send mail under `appId`'s sender and provider? Only a member of that
 * tenant (anywhere in `users/{uid}.tenants`, not just `tenants[0]`) or the operator. Without this
 * a member of one tenant could send as any other tenant, since `appId` is caller-chosen.
 * @param userData the caller's `users/{uid}` data, undefined when there is no doc
 * @param appId    the app/tenant the mail is sent for
 */
export function callerMaySendFor(userData: Record<string, unknown> | undefined, appId: string): boolean {
  if (isOperatorUserData(userData)) return true;
  const tenants = userData?.['tenants'];
  return typeof appId === 'string' && appId !== '' && Array.isArray(tenants) && tenants.includes(appId);
}

/**
 * Send an email via a configurable provider.
 * Also handles password reset emails when template === 'password_reset':
 * generates a Firebase password reset link and injects { url, email, app_name }
 * into templateVariables automatically. No authentication required for this case.
 * For all other templates/html sends, the caller must be authenticated AND belong to `appId`
 * (`appId` in `users/{uid}.tenants`, or the operator); otherwise permission-denied.
 * @param to                list of recipient email addresses; on a password reset only the first is used
 * @param cc                optional CC addresses; ignored on a password reset
 * @param bcc               optional BCC addresses; ignored on a password reset
 * @param appId             human-readable app identifier (e.g. 'scs', 'test')
 * @param html              finished HTML mail (old clients; may be empty when using a template). Ignored when `body` is set
 * @param body              composer body: the server sanitises it and wraps it in `layout` (html and text halves)
 * @param layout            'standard' (default) or 'plain'; only with `body`
 * @param attachmentName    file name shown as the «Beilage» note; only with `body`
 * @param greeting          greeting of the one recipient («Liebe Anna») for the layout's `{{greeting}}`; only with `body`
 * @param receiptYear       year of the attached receipt («2026») for the layout's `{{receiptYear}}`; only with `body`
 * @param from              sender address (derived from app config for password reset)
 * @param subject           email subject line (derived from app config for password reset)
 * (the email provider is decided by the server from app-config/{appId}.emailProvider; a `provider` sent by the client is ignored)
 * @param template          optional Mailtrap template UUID, or 'password_reset' for the reset flow
 * @param templateVariables optional variables passed to the template
 * @param loginId           reset by Benutzername instead of email (spec 1.71 §5.2) — `to` is then `[]`
 * @param tenantId           the tenant to resolve `loginId` in; falls back to `appId` when omitted
 */
export const sendEmail = onSecureCall('sendEmail',
  {
    region: 'europe-west6',
    enforceAppCheck: true,
    secrets: ['MAILGUN_SMTP_PASSWORD', 'MAILTRAP_APIKEY', 'NETZONE_SMTP_PASSWORD', 'MAILTRAP_TEST_USER', 'MAILTRAP_TEST_PASS', 'SENTRY_FUNCTIONS_DSN'],
  },
  async (request: CallableRequest<{ to: string[]; cc?: string[]; bcc?: string[]; appId: string; html?: string; body?: string; layout?: EmailLayoutChoice; attachmentName?: string; greeting?: string; receiptYear?: string; from?: string; subject?: string; provider?: string; template?: string; templateVariables?: Record<string, string>; attachments?: AttachmentRef[]; loginId?: string; tenantId?: string }>) => {
    const CF_NAME = 'sendEmail';
    checkAppCheckToken(request as any, CF_NAME);

    const { to, cc, bcc, appId, template, attachments } = request.data;
    let { html, from, subject, templateVariables } = request.data;
    // What is actually handed to the provider — the password-reset path replaces the caller's
    // marker with the tenant's own Mailtrap template UUID from `app-config`.
    let templateRef = template;
    // Plain-text alternative; only set when our own rendered template supplies it.
    let text: string | undefined;

    // `template` doubles as the discriminator for the reset branch (unauthenticated, link
    // generated server-side). 'scs_password_reset' is the legacy spelling every tenant used to
    // send; keep accepting it until all deployed apps have shipped the tenant-neutral name.
    const isPasswordReset = template === PASSWORD_RESET_TEMPLATE || template === LEGACY_PASSWORD_RESET_TEMPLATE;
    if (!isPasswordReset) {
      checkAuthentication(request as any, CF_NAME);
      const callerSnap = await getFirestore().collection('users').doc(request.auth!.uid).get();
      if (!callerMaySendFor(callerSnap.data(), appId)) {
        logger.warn(`${CF_NAME}: refused, caller ${request.auth!.uid} is not a member of the requested app`);
        throw new HttpsError('permission-denied', 'Du kannst für diese App keine E-Mails senden.');
      }
    }

    // Reset by Benutzername (spec 1.71 §5.2): the link is for the account's Auth email (real or
    // synthetic), the MAIL goes to the person's favourite email — the parent's, for a child.
    let resetAuthEmail = '';
    let resetUid = '';
    let resetLoginId = '';
    let recipients = to;
    // Reset by email: resolve the account and count the request alongside the work below (spec 1.228).
    // The promise never rejects; it is awaited at every answer of the reset flow, so a known and an
    // unknown address take the same path. A reset by Benutzername counts in its own branch.
    const resetByLoginId = isPasswordReset && typeof request.data.loginId === 'string' && !!request.data.loginId.trim();
    const resetCounted: Promise<void> = isPasswordReset && !resetByLoginId && typeof appId === 'string' && appId && Array.isArray(to) && typeof to[0] === 'string' && to[0].trim()
      ? countResetByEmail(resetRequestIp(request), to[0])
      : Promise.resolve();
    if (resetByLoginId) {
      const lookupTenantId = String(request.data.tenantId || appId);
      const loginIdInput = String(request.data.loginId);
      const found = await findUserByLoginId(lookupTenantId, loginIdInput);
      const resetName = normalizeLoginIdInput(loginIdInput);
      // a name that breaks the pattern names no account: counted by IP only
      const valid = isValidLoginId(resetName);
      await countAttempt({
        kind: 'resetRequested', account: valid ? found?.uid ?? unknownAccountOf(lookupTenantId, resetName) : '', known: valid && !!found,
        ip: resetRequestIp(request), loginName: valid ? resetName : '',
      });
      const personKey = String(found?.data['personKey'] ?? '');
      const dir = personKey ? await getFirestore().collection('address-directory').doc(`${lookupTenantId}_person.${personKey}`).get() : undefined;
      const favEmail = String(dir?.data()?.['favEmail'] ?? '');
      const fields = resetMailFields(found, favEmail);
      if (!found || !fields) {
        logger.info(`${CF_NAME}: reset by Benutzername with no account or no favourite email — responding generically`);
        return { success: true };
      }
      resetAuthEmail = (await getAuth().getUser(found.uid)).email ?? '';
      resetUid = found.uid;
      resetLoginId = fields.resetLoginId;
      recipients = fields.recipients;
    }

    if (!Array.isArray(recipients) || recipients.length === 0) {
      throw new HttpsError('invalid-argument', 'to must be a non-empty array.');
    }
    checkStringField(request as any, CF_NAME, 'appId');
    // The server decides the provider from the tenant's app-config; `request.data.provider` is
    // ignored (old clients still send it).
    const provider = await getEmailProvider(appId);

    // A composer body is wrapped by the server (design 7.7); `html` alone is an old client and goes out as sent.
    if (!isPasswordReset && request.data.body !== undefined) {
      if (typeof request.data.body !== 'string' || !request.data.body.trim()) {
        throw new HttpsError('invalid-argument', 'body must not be empty.');
      }
      try {
        ({ html, text } = await composeBody(appId, {
          body: request.data.body,
          layout: asLayoutChoice(request.data.layout),
          attachmentName: request.data.attachmentName,
          // one mail goes to every address: a personal greeting only fits a single one
          greeting: recipients.length === 1 ? request.data.greeting : undefined,
          receiptYear: request.data.receiptYear,
        }));
      } catch (error) {
        // No address, no body in the log or the report: only what identifies the cause.
        const code = error instanceof EmailTemplateError ? error.code : 'render-failed';
        logger.error(`${CF_NAME}: the mail could not be rendered (appId=${appId}, ${code})`);
        await reportToSentry({
          message: 'sendEmail: composer mail could not be rendered',
          tags: { appId, code },
          fingerprint: ['sendEmail-render', code],
        });
        throw new HttpsError('failed-precondition', 'Die E-Mail konnte nicht aufgebaut werden. Es wurde nichts gesendet.');
      }
    }

    if (isPasswordReset) {
      const config = await getAppEmailConfig(appId);
      // generatePasswordResetLink throws auth/user-not-found for an unregistered
      // address — so a reset link is only ever produced for a real account. To
      // avoid turning that into an account-enumeration oracle, swallow the error
      // and return the SAME generic success response without sending (M-3).
      let link: string;
      try {
        link = await getAuth().generatePasswordResetLink(resetAuthEmail || recipients[0], { url: config.continueUrl });
        // Firebase Auth has ONE project-wide action-handler URL, so every tenant's link comes
        // back on that host. Swap in the tenant's own domain — the oobCode is validated against
        // the project, not the host, and /auth/confirm exists in every app.
        const url = new URL(link);
        url.host = config.appDomain;
        link = url.toString();
      } catch (e: any) {
        // auth/user-not-found is expected (unregistered address); anything else is a real
        // misconfiguration (e.g. auth/unauthorized-continue-uri = appDomain missing from the
        // Auth authorized-domains list) that would otherwise be swallowed as a silent success.
        const code = e?.errorInfo?.code ?? e?.code ?? 'error';
        // With email-enumeration protection the backend no longer answers EMAIL_NOT_FOUND: an
        // unregistered address comes back as 200 without a link, which the Admin SDK turns into
        // auth/internal-error "INTERNAL ASSERT FAILED" (FUNCTIONS-2). Ask Auth whether the account exists.
        const noAccount = code === 'auth/user-not-found'
          || (code === 'auth/internal-error' && await getAuth().getUserByEmail(resetAuthEmail || recipients[0]).then(() => false, (err: any) => (err?.errorInfo?.code ?? err?.code) === 'auth/user-not-found'));
        if (noAccount) {
          logger.info(`${CF_NAME}: password-reset requested for an address with no account — responding generically`);
        } else {
          // The caller gets the same generic success either way, so this is the ONLY signal that
          // the tenant is misconfigured (typically appDomain missing from the Auth authorized
          // domains). Log AND report — a log line nobody reads is how this stayed hidden.
          // `auth/internal-error` is the Admin SDK's catch-all: the real cause (e.g. a per-address
          // rate limit) is only in the raw server response inside the message, as an UPPER_SNAKE code.
          const detail = String(e?.message ?? e).slice(0, 500);
          const serverCode = detail.match(/\b[A-Z][A-Z0-9_]{3,}\b/)?.[0] ?? 'none';
          logger.error(`${CF_NAME}: password-reset link generation FAILED (appId=${appId}, ${code}, ${serverCode}) — no email sent`, { detail });
          // Tags, not extras: Sentry scrubs any extra whose key or value contains "auth", which
          // hid both the continueUrl (…/auth/confirm) and the hint on every earlier event.
          // Fingerprint by code so a misconfigured tenant (unauthorized-continue-uri) and a
          // transient backend fault (internal-error) become separate issues.
          await reportToSentry({
            message: 'sendEmail: password-reset link generation failed',
            tags: { appId, code, serverCode, provider, appDomain: config.appDomain },
            extra: { detail },
            fingerprint: ['sendEmail-reset-link', code],
          });
        }
        await resetCounted;
        return { success: true };
      }
      from = config.from;
      subject = resetLoginId ? `Passwort für den Benutzernamen ${resetLoginId} – ${config.appName}` : `Passwort zurücksetzen – ${config.appName}`;
      // Used verbatim when the tenant has no Mailtrap template, and never wasted otherwise.
      html = buildPasswordResetHtml(link, config.appName, resetLoginId);
      // Only controlled variables — do not echo caller-supplied templateVariables
      // into the password-reset email. `login_id` is '' for an email reset so a template that
      // references the variable still renders cleanly.
      templateVariables = { url: link, email: recipients[0], app_name: config.appName, login_id: resetLoginId };
      // Our own rendered template wins; it never throws and returns undefined to fall through.
      // Next source: per-tenant Mailtrap template (app-config.mailtrapPasswordResetTemplate).
      // Without either the provider falls back to the inline plain-HTML body above.
      const own = await renderPasswordResetEmail(appId, templateVariables);
      if (own) {
        ({ subject, html, text } = own);
        templateRef = undefined;
      } else if (config.passwordResetTemplate) templateRef = config.passwordResetTemplate;
      else logger.warn(`${CF_NAME}: no mailtrapPasswordResetTemplate in app-config/${appId} — sending the plain fallback body`);
      logger.info(`${CF_NAME}: generated reset link (appId=${appId}, provider=${provider})`);
    }

    // When the caller does not supply a sender, fall back to the app's verified sender
    // address (same one used for password-reset) so the provider accepts the from-domain.
    // The reset path already has `config.from`; anywhere else the caller's sender must be on the tenant's domain.
    if (!isPasswordReset) from = effectiveSender(from, await getAppEmailConfig(appId));
    if (!from) throw new HttpsError('invalid-argument', 'from is required.');
    if (!subject) throw new HttpsError('invalid-argument', 'subject is required.');

    // The reset path ignores the request's recipients beyond the one the link is for.
    const envelope = isPasswordReset ? resetEnvelope(recipients) : { to: recipients, cc, bcc };

    // Log recipient COUNT, not addresses — PII (privacy inventory §7.2).
    logger.info(`${CF_NAME}: sending via ${provider} to ${envelope.to.length} recipient(s) (appId=${appId}, template=${templateRef ?? 'none'})`);

    // Attachments are resolved server-side from Storage (never on the password-reset path).
    const resolvedAttachments = isPasswordReset ? [] : await resolveAttachments(attachments, CF_NAME);

    try {
      await sendEmailViaProvider(provider, { from, to: envelope.to, cc: envelope.cc, bcc: envelope.bcc, subject, html: html ?? '', text, template: templateRef, templateVariables, attachments: resolvedAttachments });
      logger.info(`${CF_NAME}: email sent to ${envelope.to.length} recipient(s)${resolvedAttachments.length ? ` with ${resolvedAttachments.length} attachment(s)` : ''}`);
      await resetCounted;
    } catch (error: any) {
      logger.error(`${CF_NAME}: failed to send email`, { error: error.message });
      await resetCounted;
      await reportToSentry({
        message: 'sendEmail: provider rejected the send',
        tags: { appId, provider, template: templateRef ?? 'none' },
        extra: { error: error.message, hint: 'is the sender domain verified with the provider?' },
      });
      throw new HttpsError('internal', 'Failed to send email.');
    }
    // a reset mail a signed-in caller sent for somebody else (spec 1.228 §4.7); never for a self-service reset
    if (isPasswordReset && request.auth?.uid) await logResetByAdmin(request, resetUid, resetAuthEmail || recipients[0]);
    return { success: true };
  }
);

/**
 * Logs `resetMailByAdmin` when the reset account (its uid, else looked up by `email`) is not the caller's own.
 * Only the target uid is logged, never the link or the address. Never throws.
 */
async function logResetByAdmin(request: CallableRequest<unknown>, resolvedUid: string, email: string): Promise<void> {
  try {
    // the lookup is bounded like the log itself (ACTIVITY_CHECK_BUDGET_MS): a slow Auth never holds the answer
    const targetUid = resolvedUid || (await withinBudget(getAuth().getUserByEmail(email)))?.uid;
    if (!targetUid || targetUid === request.auth?.uid) return;
    await logAdminAction(request, { action: 'resetMailByAdmin', functionName: 'sendEmail', targetUid });
  } catch (error) {
    logger.warn(`sendEmail: the admin reset mail was not logged (${safeErrorCode(error)})`);
  }
}

