import { AvatarUsage, DefaultLanguage, NameDisplay, PersonSortCriteria, Roles, UserModel } from '@okr/shared-models';
import { die, isType, toDeliveryChannels } from '@okr/shared-util-core';

import { UserAuthFormModel } from './user-auth-form.model';
import { UserDisplayFormModel } from './user-display-form.model';
import { UserModelFormModel } from './user-model-form.model';
import { UserNotificationFormModel } from './user-notification-form.model';
import { UserPrivacyFormModel } from './user-privacy-form.model';

/**
 * Converts a Roles object to a string of comma-separated roles.
 * @param roles , e.g. { 'admin': true, 'registered': true }
 * @returns  'admin,registered'
 */
export function flattenRoles(roles: Roles): string {
  const flattenedRoles = Object.keys(roles);
  const filteredRoles = flattenedRoles.filter(role => {
    return roles[role as keyof Roles] === true;
  });
  return filteredRoles.join(',');
}

/**
 * Reverse function of flattenRoles. Converts a comma-separated string of roles into a Roles object.
 * @param roles comma-separated string of roles, e.g. 'admin,registered'
 * @returns Roles object, e.g. { 'admin': true, 'registered': true }
 */
export function structureRoles(roles: string): Roles {
  const structuredRoles = roles.split(',').filter(Boolean).reduce((acc, role) => {
    acc[role.trim() as keyof Roles] = true;
    return acc;
  }, {} as Roles);
  return structuredRoles;
}

/**
 * Roles the user editors never change (spec 1.188 Q4): `uhuModerator` is granted only by the operator through the
 * callable `setUhuModerator`, and the users rules deny any client write of it. The editors leave these out of their
 * chips and merge the stored value back on save, so a tenant admin can neither see a removable chip nor trip the rules.
 */
export const LOCKED_ROLES: readonly (keyof Roles)[] = ['uhuModerator'];

/** Like `flattenRoles`, without the `LOCKED_ROLES`: the value of an editable roles chip list. */
export function flattenEditableRoles(roles: Roles): string {
  return flattenRoles(roles).split(',').filter((role) => role !== '' && !LOCKED_ROLES.includes(role as keyof Roles)).join(',');
}

/**
 * The roles to store after an edit: the edited roles without any `LOCKED_ROLES`, plus the locked roles exactly as
 * they were stored. Returns a new object.
 * @param edited the roles from the editor (e.g. `structureRoles` of the chips)
 * @param stored the roles currently stored on the user
 */
export function mergeLockedRoles(edited: Roles, stored: Roles | undefined): Roles {
  const merged = { ...edited } as Record<string, boolean | undefined>;
  for (const role of LOCKED_ROLES) {
    delete merged[role];
    if (stored?.[role] === true) merged[role] = true;
  }
  return merged as Roles;
}

/**
 * The roles that open money, member data or the administration (spec 1.228, Plan F). Only the server op `setUserRoles`
 * writes them, and granting one needs a fresh sign-in. The users rules hold the same list (`lockedRolesUnchanged`).
 */
export const SENSITIVE_ROLES = ['admin', 'privileged', 'treasurer', 'auditor'] as const satisfies readonly (keyof Roles)[];

/** Every role; the type makes a role that is added to `Roles` but not here fail to compile. */
const ROLE_NAMES: Record<keyof Roles, true> = {
  anonymous: true, registered: true, privileged: true, contentAdmin: true, resourceAdmin: true, eventAdmin: true, memberAdmin: true,
  groupAdmin: true, treasurer: true, admin: true, kiosk: true, tripAdmin: true, uhuModerator: true, auditor: true,
};

export function isRoleName(name: string): name is keyof Roles {
  return Object.keys(ROLE_NAMES).includes(name);
}

/** The roles that come and go between two role maps. Only `true` counts: a missing and a `false` role are the same. */
export function rolesChange(before: Roles | undefined, after: Roles | undefined): { added: (keyof Roles)[]; removed: (keyof Roles)[] } {
  const held = (roles: Roles | undefined): (keyof Roles)[] => (Object.keys(roles ?? {}) as (keyof Roles)[]).filter((role) => roles?.[role] === true);
  return {
    added: held(after).filter((role) => before?.[role] !== true),
    removed: held(before).filter((role) => after?.[role] !== true),
  };
}

export function convertUserToAuthForm(user: UserModel): UserAuthFormModel {
  return {
    roles: user.roles,
  };
}

export function convertUserToDisplayForm(user: UserModel): UserDisplayFormModel {
  return {
    avatarUsage: user.avatarUsage ?? AvatarUsage.PhotoFirst,
    personSortCriteria: user.personSortCriteria ?? PersonSortCriteria.Lastname,
    userLanguage: user.userLanguage ?? DefaultLanguage,
    nameDisplay: user.nameDisplay ?? NameDisplay.FirstLast,
    showArchivedData: user.showArchivedData ?? false,
    showDebugInfo: user.showDebugInfo ?? false,
    showHelpers: user.showHelpers ?? true,
  };
}

export function convertUserToModelForm(user: UserModel, firstName = '', lastName = ''): UserModelFormModel {
  return {
    okey: user.okey ?? die('UserUtil.convertUserToForm: user.okey is mandatory.'),
    personKey: user.personKey ?? die('UserUtil.convertUserToForm: user.personKey is mandatory.'),
    firstName: user.firstName ?? firstName,
    lastName: user.lastName ?? lastName,
    loginEmail: user.loginEmail ?? die('UserUtil.convertUserToForm: user.loginEmail is mandatory.'),
    loginId: user.loginId ?? '',
    gravatarEmail: user.gravatarEmail ?? '',
    tenants: user.tenants ?? [],
    notes: user.notes ?? '',
    tags: user.tags,
  };
}

export function convertUserToNotificationForm(user: UserModel): UserNotificationFormModel {
  return {
    // toDeliveryChannels, not `?? default`: a document written before the migration holds a
    // NUMBER here, which is not null and would sail past the coalesce into the form.
    newsDelivery: toDeliveryChannels(user.newsDelivery),
    invoiceDelivery: toDeliveryChannels(user.invoiceDelivery),
  };
}
export function convertUserToPrivacyForm(user: UserModel): UserPrivacyFormModel {
  return {
    usageImages: user.usageImages ?? 0,
    usageDateOfBirth: user.usageDateOfBirth ?? 1,
    usagePostalAddress: user.usagePostalAddress ?? 1,
    usageEmail: user.usageEmail ?? 1,
    usagePhone: user.usagePhone ?? 1,
    usageName: user.usageName ?? 1,
    srvEmail: user.srvEmail ?? true,
  };
}

export function convertFormsToUser(
  authForm: UserAuthFormModel, 
  displayForm: UserDisplayFormModel,
  modelForm: UserModelFormModel,
  notificationForm: UserNotificationFormModel,
  privacyForm: UserPrivacyFormModel,
  user?: UserModel
): UserModel {
  user = convertAuthFormToUser(authForm, user);
  user = convertDisplayFormToUser(displayForm, user);
  user = convertModelFormToUser(modelForm, user);
  user = convertNotificationFormToUser(notificationForm, user);
  return convertPrivacyFormToUser(privacyForm, user);
}

export function convertAuthFormToUser(vm: UserAuthFormModel, user?: UserModel): UserModel {
  if (!user) die('user.util.convertAuthFormToUser: User is mandatory.');
  user.roles = vm.roles ? mergeLockedRoles(vm.roles, user.roles) : user.roles;
  return user;
}
export function convertDisplayFormToUser(vm: UserDisplayFormModel, user?: UserModel): UserModel {
  if (!user) die('user.util.convertDisplayFormToUser: User is mandatory.');
  user.avatarUsage = vm.avatarUsage ?? user.avatarUsage;
  user.personSortCriteria = vm.personSortCriteria ?? user.personSortCriteria;
  user.userLanguage = vm.userLanguage ?? user.userLanguage;
  user.nameDisplay = vm.nameDisplay ?? user.nameDisplay;
  user.showDebugInfo = vm.showDebugInfo ?? user.showDebugInfo;
  user.showArchivedData = vm.showArchivedData ?? user.showArchivedData;
  user.showHelpers = vm.showHelpers ?? user.showHelpers;
  return user;
}
export function convertModelFormToUser(vm: UserModelFormModel, user?: UserModel): UserModel {
  if (!user) die('user.util.convertModelFormToUser: User is mandatory.');
  user.okey = vm.okey ?? user.okey;
  user.personKey = vm.personKey ?? user.personKey;
  user.firstName = vm.firstName ?? user.firstName;
  user.lastName = vm.lastName ?? user.lastName;
  // loginId / loginEmail are the login identity (spec 1.71) — server-only, written by Cloud
  // Functions only. The form renders both read-only; never copy them back from the form.
  user.gravatarEmail = vm.gravatarEmail ?? user.gravatarEmail;
  user.tags = vm.tags ?? user.tags;
  user.tenants = vm.tenants ?? user.tenants;
  user.notes = vm.notes ?? user.notes;
  return user;
}
export function convertNotificationFormToUser(vm: UserNotificationFormModel, user?: UserModel): UserModel {
  if (!user) die('user.util.convertNotificationFormToUser: User is mandatory.');
  user.newsDelivery = toDeliveryChannels(vm.newsDelivery);
  user.invoiceDelivery = toDeliveryChannels(vm.invoiceDelivery);
  return user;
}
export function convertPrivacyFormToUser(vm: UserPrivacyFormModel, user?: UserModel): UserModel {
  if (!user) die('user.util.convertPrivacyFormToUser: User is mandatory.');
  user.usageImages = vm.usageImages ?? user.usageImages;
  user.usageDateOfBirth = vm.usageDateOfBirth ?? user.usageDateOfBirth;
  user.usagePostalAddress = vm.usagePostalAddress ?? user.usagePostalAddress;
  user.usageEmail = vm.usageEmail ?? user.usageEmail;
  user.usagePhone = vm.usagePhone ?? user.usagePhone;
  user.usageName = vm.usageName ?? user.usageName;
  user.srvEmail = vm.srvEmail ?? user.srvEmail;
  return user;
}

export function isUser(user: unknown, tenantId: string): user is UserModel {
  if (isType<UserModel>(user, new UserModel(tenantId))) {
    if (user.tenants) {
      return user.tenants.includes(tenantId);
    }
  }
  return false;
}

  /*-------------------------- search index --------------------------------*/
  /**
   * Create an index entry for a given user based on its values.
   * @param user the user for which to create the index
   * @returns the index string
   */
export function getUserIndex(user: UserModel): string {
  return `n:${user.firstName} ${user.lastName} l:${user.loginEmail} b:${user.loginId ?? ''} p:${user.personKey} u:${user.okey}`;
}

export function getUserIndexInfo(): string {
  return 'n:ame l:oginEmail b:enutzername p:ersonKey u:id';
}

/** A plausible email address: one `@`, a non-empty local part, a dotted domain, no whitespace. */
export function isPlausibleEmail(email: string | undefined): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email ?? '');
}
