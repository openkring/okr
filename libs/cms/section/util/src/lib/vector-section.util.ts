import { CategoryListModel, DrawingModel, effectiveEditRole, RoleName, Roles, UserModel } from '@okr/shared-models';
import { hasRole } from '@okr/shared-util-core';

/**
 * Helpers of the `vector` section (spec 1.239 §8.1, §11.1). Deliberately free of `@okr/instruments-vectordraw-*`:
 * the CMS must not pull the drawing libs into its static graph for a handful of role checks.
 */

/** What a vector section shows: the drawing, its placeholder before the first version, or «nicht mehr verfügbar». */
export type VectorViewState = 'missing' | 'empty' | 'ready';

/** Every role a user can hold (a Record, so a new key of `Roles` fails to compile until it is listed here). */
const ROLE_KEYS: Readonly<Record<keyof Roles, true>> = {
  anonymous: true, registered: true, privileged: true, contentAdmin: true, resourceAdmin: true, eventAdmin: true,
  memberAdmin: true, groupAdmin: true, treasurer: true, admin: true, kiosk: true, tripAdmin: true, uhuModerator: true,
  auditor: true,
};

/** Roles that open something to everyone, signed in or not ('none' is the legacy spelling of 'public'). */
const PUBLIC_ROLES: ReadonlySet<string> = new Set(['', 'none', 'public', 'anonymous']);

/** A user that holds exactly these roles (for `hasRole`). */
function userWith(roles: readonly string[]): UserModel {
  return { roles: Object.fromEntries(roles.map((role) => [role, true])) } as unknown as UserModel;
}

/** The roles a user holds; undefined when nobody is signed in. */
export function heldRoles(currentUser: UserModel | undefined): RoleName[] | undefined {
  if (!currentUser) return undefined;
  return Object.entries(currentUser.roles ?? {}).filter(([, held]) => held === true).map(([role]) => role as RoleName);
}

/**
 * Whether these roles may draw in a vector section: the section's **and** the drawing's `editRoleNeeded`
 * (absent = 'contentAdmin', `effectiveEditRole`). Nobody signed in (`roles` undefined) never edits.
 */
export function vectorSectionCanEdit(
  section: { editRoleNeeded?: RoleName }, drawing: { editRoleNeeded?: RoleName }, roles: readonly RoleName[] | undefined,
): boolean {
  if (!roles) return false;
  const user = userWith(roles);
  return hasRole(effectiveEditRole(section), user) && hasRole(effectiveEditRole(drawing), user);
}

/**
 * Whether the section is shown to someone who may not see its drawing (spec 1.239 §11.3: the form warns).
 * Compares who passes each role — nobody signed in, and a user of each single role — not a rank, so two
 * unrelated roles (treasurer vs. contentAdmin) warn too. An absent role is 'registered' on both sides: the drawing's
 * model default, and the section's as the configuration screen shows it (`roleNeeded ?? 'registered'`).
 */
export function roleMismatchWarning(sectionRole: string | undefined, drawingRole: string | undefined): boolean {
  const sectionNeeds = ((sectionRole ?? 'registered') || undefined) as RoleName | undefined;
  const drawingNeeds = (drawingRole || 'registered') as RoleName;
  const probes: (UserModel | undefined)[] = [undefined, ...Object.keys(ROLE_KEYS).map((role) => userWith([role]))];
  return probes.some((user) => hasRole(sectionNeeds, user) && !hasRole(drawingNeeds, user));
}

/** Roles the drawings rule treats as open to everyone (`pubRole` in firestore.rules). */
const DRAWING_PUBLIC_ROLES: ReadonlySet<string> = new Set(['public', 'none', 'anonymous']);
/** Roles that may read any drawing of their tenant (`isContentManager()` in firestore.rules). */
const DRAWING_CONTENT_MANAGERS: readonly RoleName[] = ['contentAdmin', 'privileged', 'admin'];

/**
 * Whether the user may see a drawing of `roleNeeded` (absent = 'registered'), as the drawings read rule decides:
 * a public role (incl. 'anonymous') is open to everyone, a content manager sees every drawing, else the role itself.
 */
export function canViewDrawing(roleNeeded: string | undefined, currentUser: UserModel | undefined): boolean {
  const role = roleNeeded || 'registered';
  if (DRAWING_PUBLIC_ROLES.has(role)) return true;
  if (!currentUser) return false;
  return hasRole(role as RoleName, currentUser) || DRAWING_CONTENT_MANAGERS.some((r) => hasRole(r, currentUser));
}

/**
 * What a vector section shows for its drawing. `missing` for an absent or archived drawing, and for a viewer
 * without the drawing's `roleNeeded` (`canView` false) — the same placeholder, so the name of a drawing the viewer
 * may not see never shows. `empty` before the first saved version.
 */
export function vectorViewState(drawing: DrawingModel | undefined, canView = true): VectorViewState {
  if (!drawing || drawing.isArchived || !canView) return 'missing';
  return drawing.documentKey ? 'ready' : 'empty';
}

/**
 * The `roles` category as the «Bearbeiten durch» select of a section offers it: only roles the user holds and never
 * a public one (editing needs a login; spec 1.239 R5, as for drawings). `keep` (the section's value now) always
 * stays, so an existing section still shows its role. Returns a copy; undefined stays undefined.
 */
export function sectionEditRoleOptions(
  roles: CategoryListModel | undefined, currentUser: UserModel | undefined, keep?: string,
): CategoryListModel | undefined {
  if (!roles) return undefined;
  const items = roles.items.filter((item) => item.name === keep
    || (!!currentUser && !PUBLIC_ROLES.has(item.name) && hasRole(item.name as RoleName, currentUser)));
  return { ...roles, items };
}
