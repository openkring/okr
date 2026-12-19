// The op `setUserRoles` of authAdmin (spec 1.228, Plan F): the only writer of the sensitive roles.
//
// The Admin SDK bypasses the Firestore rules, so this op checks what the users rule checks for an admin: the role on the
// users doc, every tenant of the target, the 'uhu' marker and the project write lock. One transaction reads the target and
// writes it, so the roles are judged and replaced as they are stored at that moment.
import { DocumentSnapshot, getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { CallableRequest, HttpsError } from 'firebase-functions/v2/https';

import { Roles, SecurityLockCollection, SecurityLockDocId, UserCollection } from '@okr/shared-models';
import { checkAdminRole, checkAppCheckToken, isOperatorUserData } from '@okr/shared-util-functions';
import { flattenRoles, isRoleName, mergeLockedRoles, rolesChange, SENSITIVE_ROLES, structureRoles } from '@okr/user-util';

import { isImpersonated } from '../_shared/impersonation';
import { requireFreshSignIn } from '../_shared/step-up';
import { hash16 } from '../security/counters';
import { markRoleWriter } from '../security/role-writer';
import { checkAdminLogged } from './admin-log';
import { withIndex } from './tenant-user';

const CF_NAME = 'setUserRoles';

function readRequest(data: unknown): { uid: string; roles: Roles } {
  const { uid, roles } = (data ?? {}) as { uid?: unknown; roles?: unknown };
  if (typeof uid !== 'string' || !uid || uid.includes('/')) throw new HttpsError('invalid-argument', 'uid is required.');
  if (typeof roles !== 'object' || roles === null || Array.isArray(roles) || Object.values(roles).some((v) => typeof v !== 'boolean')) {
    throw new HttpsError('invalid-argument', 'roles must be a map of booleans.');
  }
  return { uid, roles: roles as Roles };
}

/** checkAdminRole also takes a claim, the rules read the users doc only. */
function assertAdminDoc(caller: DocumentSnapshot): void {
  if ((caller.data()?.['roles'] as Roles | undefined)?.admin !== true) throw new HttpsError('permission-denied', 'This operation requires the admin role.');
}

const tenantsOf = (snap: DocumentSnapshot): string[] => {
  const tenants = snap.data()?.['tenants'] as unknown;
  return Array.isArray(tenants) ? (tenants as string[]) : [];
};

/** The users rule: every tenant of the target is one of the caller's, and the 'uhu' marker never passes. */
function mayWrite(caller: DocumentSnapshot, target: DocumentSnapshot): boolean {
  const own = tenantsOf(caller);
  const tenants = tenantsOf(target);
  return tenants.length > 0 && !tenants.includes('uhu') && tenants.every((t) => own.includes(t));
}

/**
 * Replaces the roles of a user. `uhuModerator` in the request is ignored, its stored value stays. Granting a sensitive role
 * needs a fresh sign-in; taking one away does not. The change itself is recorded by the trigger securityUserWritten.
 */
export async function handleSetUserRoles(request: CallableRequest<unknown>): Promise<{ ok: true }> {
  checkAppCheckToken(request as never, CF_NAME);
  const db = getFirestore();
  const callerUid = request.auth?.uid ?? '';
  await checkAdminLogged(request, { action: 'setUserRoles', functionName: CF_NAME }, async () => {
    if (isImpersonated(request.auth?.token as { impersonatedBy?: unknown } | undefined)) throw new HttpsError('permission-denied', 'Rollen ändert nur die Administratorin oder der Administrator selbst.');
    await checkAdminRole(request as never, CF_NAME);
    assertAdminDoc(await db.collection(UserCollection).doc(callerUid).get());
  });
  const { uid, roles: requested } = readRequest(request.data);

  const targetRef = db.collection(UserCollection).doc(uid);
  const changed = await db.runTransaction(async (tx) => {
    const caller = await tx.get(db.collection(UserCollection).doc(callerUid));
    const target = await tx.get(targetRef);
    const lock = await tx.get(db.collection(SecurityLockCollection).doc(SecurityLockDocId));
    assertAdminDoc(caller);   // again: the role may be gone by now
    if (!mayWrite(caller, target)) throw new HttpsError('not-found', 'Dieses Benutzerkonto gibt es nicht.');
    if (lock.exists && !isOperatorUserData(caller.data())) throw new HttpsError('failed-precondition', 'Im Moment kann nichts gespeichert werden.');

    const stored = (target.data()?.['roles'] ?? {}) as Roles;
    const { added, removed } = rolesChange(stored, mergeLockedRoles(requested, stored));
    // a retired role the user still holds is no reason to refuse the other changes
    const unknown = Object.keys(requested).filter((name) => !isRoleName(name) && (stored as Record<string, boolean>)[name] !== true);
    if (unknown.length > 0) throw new HttpsError('invalid-argument', 'unknown role.');
    if (added.length === 0 && removed.length === 0) return false;
    if (added.some((role) => (SENSITIVE_ROLES as readonly string[]).includes(role))) await requireFreshSignIn(request, CF_NAME);

    const roles = structureRoles(flattenRoles(mergeLockedRoles(requested, stored))); // true roles only
    markRoleWriter(tx, uid, stored, roles, callerUid);
    tx.update(targetRef, { ...withIndex(target, {}), roles });
    return true;
  });
  logger.info(`${CF_NAME}: ${changed ? 'roles changed' : 'nothing to change'}`, { target: hash16(uid) });
  return { ok: true };
}
