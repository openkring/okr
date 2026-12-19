// The admin callables of spec 1.228 §4.8 (rule D1, spec change 3): a `permission-denied` of a signed-in caller
// on one of these raises a `callDenied` event at once. Labels are `<export>` (a stand-alone callable of main.ts)
// or `<router>:<op>` (an op of a router's op table). Built by reading each guard; admin-callables.spec.ts pins
// that every entry names a real export or router op. Plain strings only: importing the handlers would load them.
//
// - authAdmin: every op (admin, syncPersonAccount also memberAdmin; all go through checkAdminLogged or an
//   admin/memberAdmin guard).
// - auth/index.ts: every stand-alone callable (checkAdminLogged) except listMyLoginTenants and sendEmail; and the
//   stand-alone swapLoginEmail / setLoginId of login-id-admin.ts (checkAdminLogged).
// - matrixAdmin: every op guarded by requireRole(…, ['admin']), both as `matrixAdmin:<op>` and as its stand-alone
//   alias in main.ts (each alias is an onCall over the same handler). MATRIX_ADMIN_EXCLUDED lists the ops left out.
// - operator callables whose handler starts with assertOperator / requireOperator.
//
// Not listed: `stepUp` and the ops stepUpOptions / stepUpVerify of `passkey`. Every member may call them. They answer
// `permission-denied` to an impersonation session, stepUpOptions also for a tenant the caller does not belong to; a
// failed confirmation has its own rule (S3, auth/step-up.ts).

const AUTH_ADMIN_OPS = [
  'createCustomToken', 'createFirebaseUser', 'getUidByEmail', 'getFirebaseUser', 'setPassword', 'updateFirebaseUser',
  'listFirebaseUsers', 'listBkUsers', 'deleteFirebaseAuthUser', 'swapLoginEmail', 'setLoginId', 'syncPersonAccount',
  'setUserRoles',
] as const;

const AUTH_CALLABLES = [
  'createCustomToken', 'createFirebaseUser', 'getUidByEmail', 'getFirebaseUser', 'setPassword', 'updateFirebaseUser',
  'listFirebaseUsers', 'listBkUsers', 'deleteFirebaseAuthUser',
] as const;

const LOGIN_ID_CALLABLES = ['swapLoginEmail', 'setLoginId'] as const;

const MATRIX_ADMIN_OPS = [
  'listMatrixRooms', 'getRoomDetails', 'getAllMembersFromRoom', 'getRoomMessages', 'getMemberDetails', 'addMatrixRoomAlias',
  'deleteMatrixRoom', 'renameMatrixRoom', 'setKioskCallRoomPolicy', 'deactivateMatrixUser', 'repairMatrixDisplayNames',
  'repairMatrixAvatars', 'backfillMatrixRoomTenants', 'listUnassignedMatrixRooms', 'assignMatrixRoomTenants',
] as const;

/** matrixAdmin ops (and their stand-alone aliases) not on the list, with the reason. */
export const MATRIX_ADMIN_EXCLUDED: Readonly<Record<string, string>> = {
  auditGroupRoomMembers: 'also admits memberAdmin and groupAdmin: a group admin refused for another group is no attack signal',
  pruneGroupRoomExtras: 'also admits memberAdmin and groupAdmin',
  reconcileGroupRoomMembers: 'also admits memberAdmin and groupAdmin',
  syncRoomPostPolicy: 'also admits memberAdmin and groupAdmin',
};

const OPERATOR_CALLABLES = [
  'createWebsite', 'setWebsiteArchived', 'updateWebsiteOperator', 'checkWebsiteLinks', 'listWebsiteReview',
  'updateGeminiControl', 'getBillingOverview', 'setTenantBilling', 'setTenantState', 'clearBillingFlags',
  'handleSecurityEvent', 'setSecurityLock', 'exportSecurityReport',
] as const;

/** Labels (`<export>` or `<router>:<op>`) of the callables whose denial is rule D1 (deniedAdminCall). */
export const ADMIN_CALLABLES: ReadonlySet<string> = new Set<string>([
  ...AUTH_ADMIN_OPS.map((op) => `authAdmin:${op}`),
  ...AUTH_CALLABLES,
  ...LOGIN_ID_CALLABLES,
  ...MATRIX_ADMIN_OPS.map((op) => `matrixAdmin:${op}`),
  ...MATRIX_ADMIN_OPS,
  ...OPERATOR_CALLABLES,
]);
