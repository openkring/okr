// The admin callables of spec 1.228 §4.8 (rule D1, spec change 3): a `permission-denied` of a signed-in caller
// on one of these raises a `callDenied` event at once. Labels are `<export>` (a stand-alone callable of main.ts)
// or `<router>:<op>` (an op of a router's op table). Built by reading each guard; admin-callables.spec.ts pins
// that every entry names a real export or router op. Plain strings only: importing the handlers would load them.
//
// - authAdmin: every op (admin, syncPersonAccount also memberAdmin; all go through checkAdminLogged or an
//   admin/memberAdmin guard).
// - auth/index.ts: every stand-alone callable (checkAdminLogged) except listMyLoginTenants and sendEmail.
// - matrixAdmin: every op guarded by requireRole(…, ['admin']). Left out: auditGroupRoomMembers,
//   pruneGroupRoomExtras, reconcileGroupRoomMembers and syncRoomPostPolicy, which also admit memberAdmin and
//   groupAdmin (a group admin refused for another group is no attack signal).
// - operator callables whose handler starts with assertOperator / requireOperator.

const AUTH_ADMIN_OPS = [
  'createCustomToken', 'createFirebaseUser', 'getUidByEmail', 'getFirebaseUser', 'setPassword', 'updateFirebaseUser',
  'listFirebaseUsers', 'listBkUsers', 'deleteFirebaseAuthUser', 'swapLoginEmail', 'setLoginId', 'syncPersonAccount',
] as const;

const AUTH_CALLABLES = [
  'createCustomToken', 'createFirebaseUser', 'getUidByEmail', 'getFirebaseUser', 'setPassword', 'updateFirebaseUser',
  'listFirebaseUsers', 'listBkUsers', 'deleteFirebaseAuthUser',
] as const;

const MATRIX_ADMIN_OPS = [
  'listMatrixRooms', 'getRoomDetails', 'getAllMembersFromRoom', 'getRoomMessages', 'getMemberDetails', 'addMatrixRoomAlias',
  'deleteMatrixRoom', 'renameMatrixRoom', 'setKioskCallRoomPolicy', 'deactivateMatrixUser', 'repairMatrixDisplayNames',
  'repairMatrixAvatars', 'backfillMatrixRoomTenants', 'listUnassignedMatrixRooms', 'assignMatrixRoomTenants',
] as const;

const OPERATOR_CALLABLES = [
  'createWebsite', 'setWebsiteArchived', 'updateWebsiteOperator', 'checkWebsiteLinks', 'listWebsiteReview',
  'updateGeminiControl', 'getBillingOverview', 'setTenantBilling', 'setTenantState', 'clearBillingFlags',
  'handleSecurityEvent',
] as const;

/** Labels (`<export>` or `<router>:<op>`) of the callables whose denial is rule D1 (deniedAdminCall). */
export const ADMIN_CALLABLES: ReadonlySet<string> = new Set<string>([
  ...AUTH_ADMIN_OPS.map((op) => `authAdmin:${op}`),
  ...AUTH_CALLABLES,
  ...MATRIX_ADMIN_OPS.map((op) => `matrixAdmin:${op}`),
  ...OPERATOR_CALLABLES,
]);
