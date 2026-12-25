import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UserModel, NameDisplay, PersonSortCriteria, DeliveryChannel, AvatarUsage, defaultNotifications, PrivacyUsage, Roles, Language } from '@okr/shared-models';
import * as coreUtils from '@okr/shared-util-core';
import {
  isPlausibleEmail,
  flattenEditableRoles,
  flattenRoles,
  isRoleName,
  mergeLockedRoles,
  rolesChange,
  SENSITIVE_ROLES,
  structureRoles,
  convertUserToAuthForm,
  convertUserToDisplayForm,
  convertUserToModelForm,
  convertUserToNotificationForm,
  convertUserToPrivacyForm,
  convertAuthFormToUser,
  convertDisplayFormToUser,
  convertModelFormToUser,
  convertNotificationFormToUser,
  convertPrivacyFormToUser,
  isUser,
  getUserIndex,
  getUserIndexInfo,
} from './user.util';
import { UserAuthFormModel } from './user-auth-form.model';
import { UserDisplayFormModel } from './user-display-form.model';
import { UserModelFormModel } from './user-model-form.model';
import { UserNotificationFormModel } from './user-notification-form.model';
import { UserPrivacyFormModel } from './user-privacy-form.model';

// Mock shared utility functions
vi.mock('@okr/shared-util-core', async importOriginal => {
  const actual = await importOriginal<typeof coreUtils>();
  return {
    ...actual,
    isType: vi.fn(),
  };
});

describe('User Utils', () => {
  const mockIsType = vi.mocked(coreUtils.isType);
  const tenantId = 'tenant-1';
  let user: UserModel;

  beforeEach(() => {
    vi.clearAllMocks();
    user = new UserModel(tenantId);
    user.okey = 'user-1';
    user.personKey = 'person-1';
    user.firstName = 'John';
    user.lastName = 'Doe';
    user.loginEmail = 'john.doe@example.com';
    user.gravatarEmail = 'gravatar@example.com';
    user.roles = { admin: true, registered: true };
    user.userLanguage = Language.EN;
    user.showDebugInfo = true;
    user.showArchivedData = false;
    user.avatarUsage = AvatarUsage.PhotoFirst;
    user.nameDisplay = NameDisplay.LastFirst;
    user.personSortCriteria = PersonSortCriteria.Firstname;
    user.newsDelivery = [DeliveryChannel.Email];
    user.invoiceDelivery = [DeliveryChannel.Email];
    user.usageImages = PrivacyUsage.Protected;
    user.usageDateOfBirth = PrivacyUsage.Restricted;
  });

  describe('Roles functions', () => {
    it('flattenRoles should convert a Roles object to a comma-separated string', () => {
      const roles: Roles = { admin: true, registered: true };
      expect(flattenRoles(roles)).toBe('admin,registered');
    });

    it('structureRoles should convert a comma-separated string to a Roles object', () => {
      const rolesString = 'admin,registered';
      const expectedRoles: Roles = { admin: true, registered: true };
      expect(structureRoles(rolesString)).toEqual(expectedRoles);
    });

    it('structureRoles should return an empty Roles object for an empty string', () => {
      expect(structureRoles('')).toEqual({});
    });

    it('flattenEditableRoles leaves out uhuModerator', () => {
      expect(flattenEditableRoles({ registered: true, uhuModerator: true, admin: true })).toBe('registered,admin');
      expect(flattenEditableRoles({ uhuModerator: true })).toBe('');
    });

    it('mergeLockedRoles keeps a stored uhuModerator the editor did not show', () => {
      expect(mergeLockedRoles({ registered: true }, { registered: true, admin: true, uhuModerator: true })).toEqual({ registered: true, uhuModerator: true });
    });

    it('mergeLockedRoles never grants uhuModerator from the editor', () => {
      expect(mergeLockedRoles({ registered: true, uhuModerator: true }, { registered: true })).toEqual({ registered: true });
      expect(mergeLockedRoles({ registered: true, uhuModerator: true }, undefined)).toEqual({ registered: true });
    });
  });

  describe('Form Conversion functions', () => {
    it('convertUserToAuthForm should convert user to auth form model', () => {
      const form = convertUserToAuthForm(user);
      expect(form.roles).toEqual({ admin: true, registered: true });
    });

    it('convertUserToDisplayForm should convert user to display form model', () => {
      const form = convertUserToDisplayForm(user);
      expect(form.userLanguage).toBe(Language.EN);
      expect(form.nameDisplay).toBe(NameDisplay.LastFirst);
    });

    it('convertUserToModelForm should convert user to model form model', () => {
      const form = convertUserToModelForm(user, 'John', 'Doe');
      expect(form.okey).toBe('user-1');
      expect(form.loginEmail).toBe('john.doe@example.com');
    });

    it('convertUserToNotificationForm should convert user to notification form model', () => {
      // a document from before spec 1.241: only the old field, no `notifications`
      const legacy = { ...user, newsDelivery: [DeliveryChannel.Email], notifications: undefined } as unknown as UserModel;
      expect(convertUserToNotificationForm(legacy).notifications.invitation).toEqual([DeliveryChannel.Email]);
      const chosen = { ...user, notifications: { ...defaultNotifications(), event: [] } } as UserModel;
      expect(convertUserToNotificationForm(chosen).notifications.event).toEqual([]);
    });

    it('convertUserToPrivacyForm should convert user to privacy form model', () => {
      const form = convertUserToPrivacyForm(user);
      expect(form.usageImages).toBe(PrivacyUsage.Protected);
      expect(form.usageDateOfBirth).toBe(PrivacyUsage.Restricted);
    });

    it('convertAuthFormToUser should update user from auth form model', () => {
      const form: UserAuthFormModel = { roles: { admin: true } };
      const updatedUser = convertAuthFormToUser(form, user);
      expect(updatedUser.roles).toEqual({ admin: true });
    });

    it('convertAuthFormToUser keeps the stored uhuModerator role', () => {
      const moderator = { ...user, roles: { registered: true, uhuModerator: true } } as UserModel;
      expect(convertAuthFormToUser({ roles: { admin: true } }, moderator).roles).toEqual({ admin: true, uhuModerator: true });
    });

    it('convertDisplayFormToUser should update user from display form model', () => {
      const form: UserDisplayFormModel = {
        avatarUsage: AvatarUsage.GravatarFirst,
        personSortCriteria: PersonSortCriteria.Firstname,
        userLanguage: Language.GE,
        nameDisplay: NameDisplay.FirstLast,
        showArchivedData: false,
        showDebugInfo: true,
        showHelpers: false,
      };
      const updatedUser = convertDisplayFormToUser(form, user);
      expect(updatedUser.userLanguage).toBe(Language.GE);
      expect(updatedUser.nameDisplay).toBe(NameDisplay.FirstLast);
    });

    it('convertModelFormToUser should update user from model form model', () => {
      const form: UserModelFormModel = { gravatarEmail: 'new@gravatar.com' } as UserModelFormModel;
      const updatedUser = convertModelFormToUser(form, user);
      expect(updatedUser.gravatarEmail).toBe('new@gravatar.com');
    });

    it('convertModelFormToUser never copies loginEmail/loginId back (spec 1.71 — server-only)', () => {
      const form: UserModelFormModel = {
        gravatarEmail: 'new@gravatar.com',
        loginEmail: 'spoofed@evil.example',
        loginId: 'spoofed_id',
      } as UserModelFormModel;
      const updatedUser = convertModelFormToUser(form, user);
      expect(updatedUser.loginEmail).toBe('john.doe@example.com');
      expect(updatedUser.loginId).toBe('');
    });

    it('convertNotificationFormToUser should update user from notification form model', () => {
      const newsDelivery = [...user.newsDelivery];
      const form: UserNotificationFormModel = { notifications: { ...defaultNotifications(), news: [], event: [DeliveryChannel.Email] } };
      const updatedUser = convertNotificationFormToUser(form, user);
      expect(updatedUser.notifications).toEqual(form.notifications);
      expect(updatedUser.newsDelivery).toEqual(newsDelivery);
    });

    it('convertPrivacyFormToUser should update user from privacy form model', () => {
      const form: UserPrivacyFormModel = {
        usageImages: PrivacyUsage.Public,
        usageDateOfBirth: PrivacyUsage.Public,
        usagePostalAddress: PrivacyUsage.Public,
        usageEmail: PrivacyUsage.Public,
        usagePhone: PrivacyUsage.Public,
        usageName: PrivacyUsage.Public,
        srvEmail: false
      };
      const updatedUser = convertPrivacyFormToUser(form, user);
      expect(updatedUser.usageImages).toBe(PrivacyUsage.Public);
    });
  });

  describe('isUser', () => {
    it('returns true when the type matches and the tenant is included', () => {
      mockIsType.mockReturnValue(true);
      const u = { tenants: [tenantId] };
      expect(isUser(u, tenantId)).toBe(true);
      expect(mockIsType).toHaveBeenCalledWith(u, expect.any(UserModel));
    });
    it('returns false when the tenant is not included', () => {
      mockIsType.mockReturnValue(true);
      expect(isUser({ tenants: ['other-tenant'] }, tenantId)).toBe(false);
      expect(isUser({}, tenantId)).toBe(false);
    });
    it('returns false when the type does not match', () => {
      mockIsType.mockReturnValue(false);
      expect(isUser({ tenants: [tenantId] }, tenantId)).toBe(false);
    });
  });

  describe('Index functions', () => {
    it('getUserIndex should return a formatted index string', () => {
      const index = getUserIndex(user);
      expect(index).toBe('n:John Doe l:john.doe@example.com b: p:person-1 u:user-1');
    });

    it('getUserIndex contains the Benutzername', () => {
      const u = new UserModel(tenantId);
      u.loginId = 'max_mueller';
      expect(getUserIndex(u)).toContain('b:max_mueller');
    });

    it('getUserIndexInfo should return the info string', () => {
      expect(getUserIndexInfo()).toBe('n:ame l:oginEmail b:enutzername p:ersonKey u:id');
    });
  });

  it('converts a legacy numeric delivery value on read', () => {
    const user = new UserModel('scs');
    (user as unknown as Record<string, unknown>)['newsDelivery'] = 0;    // legacy DeliveryType.Mail
    (user as unknown as Record<string, unknown>)['invoiceDelivery'] = 4; // legacy InAppNotification
    delete (user as Partial<UserModel>).notifications;
    const { notifications } = convertUserToNotificationForm(user);
    expect(notifications.news).toEqual([DeliveryChannel.Post]);
    expect(notifications.invoice).toEqual([DeliveryChannel.Chat]);
  });
});

describe('isPlausibleEmail', () => {
  it('accepts an ordinary address', () => {
    expect(isPlausibleEmail('anna.muster@seeclub.org')).toBe(true);
  });

  it('rejects missing parts, whitespace and empty input', () => {
    for (const bad of ['', undefined, 'anna', 'anna@', '@seeclub.org', 'anna@seeclub', 'an na@seeclub.org', 'a@b@c.ch']) {
      expect(isPlausibleEmail(bad)).toBe(false);
    }
  });
});

describe('role changes', () => {
  describe('rolesChange', () => {
    it('lists the true roles that come and go', () => {
      expect(rolesChange({ registered: true, admin: true }, { registered: true, treasurer: true })).toEqual({ added: ['treasurer'], removed: ['admin'] });
    });

    it('reads a missing role, a false one and missing roles alike', () => {
      expect(rolesChange({ registered: true, admin: false }, { registered: true })).toEqual({ added: [], removed: [] });
      expect(rolesChange(undefined, { admin: true })).toEqual({ added: ['admin'], removed: [] });
      expect(rolesChange({ admin: true }, undefined)).toEqual({ added: [], removed: ['admin'] });
    });
  });

  it('isRoleName knows the roles and nothing inherited', () => {
    for (const role of SENSITIVE_ROLES) expect(isRoleName(role)).toBe(true);
    expect(isRoleName('uhuModerator')).toBe(true);
    for (const name of ['superuser', '', 'constructor', '__proto__']) expect(isRoleName(name)).toBe(false);
  });
});
