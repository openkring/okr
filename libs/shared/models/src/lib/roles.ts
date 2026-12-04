/**
 * Role-based Authorization
 * see https://fireship.io/lessons/role-based-authorization-with-firestore-nosql-and-angular-5/
 */
export type Roles = {
  anonymous?: boolean;
  registered?: boolean;
  privileged?: boolean;
  contentAdmin?: boolean;
  resourceAdmin?: boolean;
  eventAdmin?: boolean;
  memberAdmin?: boolean;
  groupAdmin?: boolean;
  treasurer?: boolean;
  admin?: boolean;
  kiosk?: boolean;
  tripAdmin?: boolean;         // adds, corrects and backdates Logbuch trips (no 15-min window)
  uhuModerator?: boolean;     // moderates UHU (Users Help Users) across clubs; set only by the operator
  auditor?: boolean;          // read-only access to closed accounting periods (Revisor)
};

// had to move type definition of RoleName into env.ts to avoid circular dependency
export type AdminRole = 'contentAdmin' | 'resourceAdmin' | 'memberAdmin' | 'eventAdmin' | 'treasurer' | 'admin';
export type RoleLevel = 'anonymous' | 'registered' | 'privileged' | 'admin';
