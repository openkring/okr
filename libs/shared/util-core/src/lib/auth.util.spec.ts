import { PrivacyAccessor, PrivacyUsage, RoleName, Roles, UserModel } from '@okr/shared-models';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkAuthorization,
  hasRole,
  isAdmin,
  isKioskOnly,
  isOperator,
  isUhuModerator,
  isUserOfTenant,
  shouldRedirectKiosk,
  isPrivileged,
  isPrivilegedOr,
  isSensitiveFieldVisible,
  isVaultFieldVisible,
  isVisibleToUser
} from './auth.util';
import * as logUtil from './log.util';

// Mock the log.util module
vi.mock('./log.util', () => ({
  die: vi.fn(),
  warn: vi.fn()
}));

describe('auth.util', () => {
  const mockDie = vi.mocked(logUtil.die);

  // Helper function to create a test user with specific roles
  const createUserWithRoles = (roles: Partial<Roles>): UserModel => ({
      key: 'test-user',
      name: 'Test User',
      email: 'test@example.com',
      roles: {
          registered: false,
          privileged: false,
          contentAdmin: false,
          resourceAdmin: false,
          eventAdmin: false,
          memberAdmin: false,
          treasurer: false,
          admin: false,
          groupAdmin: false,
          ...roles
      },
      // Add other required UserModel properties as needed
  } as unknown as UserModel);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('checkAuthorization', () => {
    it('should return true when no user and public role is allowed', () => {
      const result = checkAuthorization(['public']);
      expect(result).toBe(true);
    });

    it('should return false when no user and public role is not allowed', () => {
      const result = checkAuthorization(['admin']);
      expect(result).toBe(false);
    });

    it('should return true when user has one of the allowed roles', () => {
      const user = createUserWithRoles({ admin: true });
      const result = checkAuthorization(['admin', 'memberAdmin'], user);
      expect(result).toBe(true);
    });

    it('should return false when user does not have any allowed roles', () => {
      const user = createUserWithRoles({ registered: true });
      const result = checkAuthorization(['admin', 'memberAdmin'], user);
      expect(result).toBe(false);
    });

    it('should return true when user has multiple allowed roles', () => {
      const user = createUserWithRoles({ admin: true, memberAdmin: true });
      const result = checkAuthorization(['admin'], user);
      expect(result).toBe(true);
    });

    it('should handle empty allowed roles array', () => {
      const user = createUserWithRoles({ admin: true });
      const result = checkAuthorization([], user);
      expect(result).toBe(false);
    });
  });

  describe('hasRole', () => {
    it('should return true when role is undefined', () => {
      const user = createUserWithRoles({});
      const result = hasRole(undefined, user);
      expect(result).toBe(true);
    });

    it('should return true for "public" role, logged in or not', () => {
      expect(hasRole('public', createUserWithRoles({}))).toBe(true);
      expect(hasRole('public', undefined)).toBe(true);
    });

    it('should treat the legacy "none" role as public', () => {
      expect(hasRole('none' as RoleName, createUserWithRoles({}))).toBe(true);
      expect(hasRole('none' as RoleName, undefined)).toBe(true);
    });

    it('should return true when user has registered role and checks for registered', () => {
      const user = createUserWithRoles({ registered: true });
      const result = hasRole('registered', user);
      expect(result).toBe(true);
    });

    it('should return true when user has admin role and checks for registered (admin includes registered)', () => {
      const user = createUserWithRoles({ admin: true });
      const result = hasRole('registered', user);
      expect(result).toBe(true);
    });

    it('should return true when user has kiosk role and checks for registered (kiosk is a logged-in account)', () => {
      const user = createUserWithRoles({ kiosk: true });
      const result = hasRole('registered', user);
      expect(result).toBe(true);
    });

    it('should return false when user has kiosk role and checks for privileged', () => {
      const user = createUserWithRoles({ kiosk: true });
      const result = hasRole('privileged', user);
      expect(result).toBe(false);
    });

    it('should return true when user has tripAdmin role and checks for tripAdmin', () => {
      expect(hasRole('tripAdmin', createUserWithRoles({ tripAdmin: true }))).toBe(true);
    });

    it('should return true when user has admin role and checks for tripAdmin (admin includes tripAdmin)', () => {
      expect(hasRole('tripAdmin', createUserWithRoles({ admin: true }))).toBe(true);
    });

    it('should return false when user has kiosk role and checks for tripAdmin (kiosk cannot backdate trips)', () => {
      expect(hasRole('tripAdmin', createUserWithRoles({ kiosk: true }))).toBe(false);
    });

    it('should return true when user has tripAdmin role and checks for kiosk (Logbuch writer menu rows)', () => {
      expect(hasRole('kiosk', createUserWithRoles({ tripAdmin: true }))).toBe(true);
    });

    it('should return true when user has tripAdmin role and checks for registered', () => {
      expect(hasRole('registered', createUserWithRoles({ tripAdmin: true }))).toBe(true);
    });

    it('should return false when user has tripAdmin role and checks for admin', () => {
      expect(hasRole('admin', createUserWithRoles({ tripAdmin: true }))).toBe(false);
    });

    it('should return true when user has privileged role and checks for privileged', () => {
      const user = createUserWithRoles({ privileged: true });
      const result = hasRole('privileged', user);
      expect(result).toBe(true);
    });

    it('should return true when user has admin role and checks for privileged (admin includes privileged)', () => {
      const user = createUserWithRoles({ admin: true });
      const result = hasRole('privileged', user);
      expect(result).toBe(true);
    });

    it('should return true when user has memberAdmin role and checks for memberAdmin', () => {
      const user = createUserWithRoles({ memberAdmin: true });
      const result = hasRole('memberAdmin', user);
      expect(result).toBe(true);
    });

    it('should return true when user has admin role and checks for memberAdmin (admin includes memberAdmin)', () => {
      const user = createUserWithRoles({ admin: true });
      const result = hasRole('memberAdmin', user);
      expect(result).toBe(true);
    });

    it('should return true when user has contentAdmin role and checks for contentAdmin', () => {
      const user = createUserWithRoles({ contentAdmin: true });
      const result = hasRole('contentAdmin', user);
      expect(result).toBe(true);
    });

    it('should return true when user has resourceAdmin role and checks for resourceAdmin', () => {
      const user = createUserWithRoles({ resourceAdmin: true });
      const result = hasRole('resourceAdmin', user);
      expect(result).toBe(true);
    });

    it('should return true when user has eventAdmin role and checks for eventAdmin', () => {
      const user = createUserWithRoles({ eventAdmin: true });
      const result = hasRole('eventAdmin', user);
      expect(result).toBe(true);
    });

    it('should return true when user has treasurer role and checks for treasurer', () => {
      const user = createUserWithRoles({ treasurer: true });
      const result = hasRole('treasurer', user);
      expect(result).toBe(true);
    });

    it('should return true when user has groupAdmin role and checks for groupAdmin', () => {
      const user = createUserWithRoles({ groupAdmin: true });
      const result = hasRole('groupAdmin', user);
      expect(result).toBe(true);
    });

    it('should return true when user has admin role and checks for admin', () => {
      const user = createUserWithRoles({ admin: true });
      const result = hasRole('admin', user);
      expect(result).toBe(true);
    });

    it('should return true when no user and checks for public role', () => {
      const result = hasRole('public');
      expect(result).toBe(true);
    });

    it('should return true when user exists and checks for public role', () => {
      const user = createUserWithRoles({ registered: true });
      const result = hasRole('public', user);
      expect(result).toBe(true); // 'public' means visible to everyone, including authenticated users
    });

    it('should return false when user does not have required role', () => {
      const user = createUserWithRoles({ registered: true });
      const result = hasRole('admin', user);
      expect(result).toBe(false);
    });

    it('should deny an unknown role without throwing (a newer role in the DB than in the bundle)', () => {
      const user = createUserWithRoles({ admin: true });
      expect(hasRole('unknownRole' as RoleName, user)).toBe(false);
      expect(mockDie).not.toHaveBeenCalledWith('AuthUtil.hasRole: unknown role claimed: unknownRole');
      expect(vi.mocked(logUtil.warn)).toHaveBeenCalledWith('AuthUtil.hasRole: unknown role claimed: unknownRole');
    });
  });

  describe('isAdmin', () => {
    it('should return true when user has admin role', () => {
      const user = createUserWithRoles({ admin: true });
      const result = isAdmin(user);
      expect(result).toBe(true);
    });

    it('should return false when user does not have admin role', () => {
      const user = createUserWithRoles({ privileged: true });
      const result = isAdmin(user);
      expect(result).toBe(false);
    });

    it('should return false when no user provided', () => {
      const result = isAdmin();
      expect(result).toBe(false);
    });
  });

  describe('isOperator', () => {
    it('is true for an admin whose tenants are exactly [bka]', () => {
      expect(isOperator({ ...createUserWithRoles({ admin: true }), tenants: ['bka'] })).toBe(true);
    });

    it('is false for a bka user without admin', () => {
      expect(isOperator({ ...createUserWithRoles({ privileged: true }), tenants: ['bka'] })).toBe(false);
    });

    it('is false for an admin of another tenant, or one that also lists bka', () => {
      expect(isOperator({ ...createUserWithRoles({ admin: true }), tenants: ['scs'] })).toBe(false);
      expect(isOperator({ ...createUserWithRoles({ admin: true }), tenants: ['bka', 'scs'] })).toBe(false);
    });

    it('is false without a user', () => {
      expect(isOperator()).toBe(false);
    });
  });

  describe('isUhuModerator', () => {
    it('is true for the operator', () => {
      expect(isUhuModerator({ ...createUserWithRoles({ admin: true }), tenants: ['bka'] })).toBe(true);
    });

    it('is true for a user with the uhuModerator role', () => {
      expect(isUhuModerator({ ...createUserWithRoles({ uhuModerator: true }), tenants: ['scs'] })).toBe(true);
    });

    it('is false for an admin of a club tenant', () => {
      expect(isUhuModerator({ ...createUserWithRoles({ admin: true }), tenants: ['scs'] })).toBe(false);
    });

    it('is false without a user or a role', () => {
      expect(isUhuModerator()).toBe(false);
      expect(isUhuModerator(createUserWithRoles({ registered: true }))).toBe(false);
    });

    it('hasRole(uhuModerator) covers only the role itself, not admin', () => {
      expect(hasRole('uhuModerator', createUserWithRoles({ admin: true }))).toBe(false);
      expect(hasRole('uhuModerator', createUserWithRoles({ uhuModerator: true }))).toBe(true);
    });

    it('the uhuModerator role grants no other role', () => {
      const user = createUserWithRoles({ uhuModerator: true });
      expect(hasRole('admin', user)).toBe(false);
      expect(hasRole('registered', user)).toBe(false);
    });
  });

  describe('isPrivileged', () => {
    it('should return true when user has privileged role', () => {
      const user = createUserWithRoles({ privileged: true });
      const result = isPrivileged(user);
      expect(result).toBe(true);
    });

    it('should return true when user has admin role (admin includes privileged)', () => {
      const user = createUserWithRoles({ admin: true });
      const result = isPrivileged(user);
      expect(result).toBe(true);
    });

    it('should return false when user does not have privileged or admin role', () => {
      const user = createUserWithRoles({ registered: true });
      const result = isPrivileged(user);
      expect(result).toBe(false);
    });

    it('should return false when no user provided', () => {
      const result = isPrivileged();
      expect(result).toBe(false);
    });
  });

  describe('isPrivilegedOr', () => {
    it('should return true when user has privileged role', () => {
      const user = createUserWithRoles({ privileged: true });
      const result = isPrivilegedOr('memberAdmin', user);
      expect(result).toBe(true);
    });

    it('should return true when user has the specified role', () => {
      const user = createUserWithRoles({ memberAdmin: true });
      const result = isPrivilegedOr('memberAdmin', user);
      expect(result).toBe(true);
    });

    it('should return true when user has both privileged and specified role', () => {
      const user = createUserWithRoles({ privileged: true, memberAdmin: true });
      const result = isPrivilegedOr('memberAdmin', user);
      expect(result).toBe(true);
    });

    it('should return true when user has admin role (admin includes privileged)', () => {
      const user = createUserWithRoles({ admin: true });
      const result = isPrivilegedOr('memberAdmin', user);
      expect(result).toBe(true);
    });

    it('should return false when user has neither privileged nor specified role', () => {
      const user = createUserWithRoles({ registered: true });
      const result = isPrivilegedOr('memberAdmin', user);
      expect(result).toBe(false);
    });

    it('should return false when no user provided', () => {
      const result = isPrivilegedOr('memberAdmin');
      expect(result).toBe(false);
    });
  });

  describe('isVisibleToUser', () => {
    it('should return true for public privacy when no user', () => {
      const result = isVisibleToUser('public');
      expect(result).toBe(true);
    });

    it('should return true for public privacy when user is registered', () => {
      const user = createUserWithRoles({ registered: true });
      const result = isVisibleToUser('public', user);
      expect(result).toBe(true);
    });

    it('should return true for public privacy when user is admin', () => {
      const user = createUserWithRoles({ admin: true });
      const result = isVisibleToUser('public', user);
      expect(result).toBe(true);
    });

    it('should return false for registered privacy when no user', () => {
      const result = isVisibleToUser('registered');
      expect(result).toBe(false);
    });

    it('should return true for registered privacy when user is registered', () => {
      const user = createUserWithRoles({ registered: true });
      const result = isVisibleToUser('registered', user);
      expect(result).toBe(true);
    });

    it('should return true for privileged privacy when user is privileged', () => {
      const user = createUserWithRoles({ privileged: true });
      const result = isVisibleToUser('privileged', user);
      expect(result).toBe(true);
    });

    it('should return true for admin privacy when user is admin', () => {
      const user = createUserWithRoles({ admin: true });
      const result = isVisibleToUser('admin', user);
      expect(result).toBe(true);
    });

    it('should return false for privileged privacy when user is only registered', () => {
      const user = createUserWithRoles({ registered: true });
      const result = isVisibleToUser('privileged', user);
      expect(result).toBe(false);
    });

    it('should return false for admin privacy when user is only privileged', () => {
      const user = createUserWithRoles({ privileged: true });
      const result = isVisibleToUser('admin', user);
      expect(result).toBe(false);
    });

    it('should call die for unknown privacy accessor', () => {
      const user = createUserWithRoles({});
      isVisibleToUser('unknownAccessor' as PrivacyAccessor, user);
      expect(mockDie).toHaveBeenCalledWith('AuthUtil.isVisibleToUser: unknown privacy accessor: unknownAccessor');
    });

    it('should hide a privileged field from memberAdmin (no memberAdmin rung on the accessor ladder)', () => {
      const user = createUserWithRoles({ memberAdmin: true });
      const result = isVisibleToUser('privileged', user);
      expect(result).toBe(false);
    });

    it('should respect role hierarchy - admin can see privileged content', () => {
      const user = createUserWithRoles({ admin: true });
      const result = isVisibleToUser('privileged', user);
      expect(result).toBe(true);
    });

    it('should respect role hierarchy - admin can see registered content', () => {
      const user = createUserWithRoles({ admin: true });
      const result = isVisibleToUser('registered', user);
      expect(result).toBe(true);
    });

    it('should respect role hierarchy - privileged can see registered content', () => {
      const user = createUserWithRoles({ privileged: true });
      const result = isVisibleToUser('registered', user);
      expect(result).toBe(true);
    });
  });

  describe('isKioskOnly', () => {
    it('returns true when kiosk is the only true role', () => {
      const user = createUserWithRoles({ kiosk: true });
      expect(isKioskOnly(user)).toBe(true);
    });

    it('returns false when the user is admin as well', () => {
      const user = createUserWithRoles({ kiosk: true, admin: true });
      expect(isKioskOnly(user)).toBe(false);
    });

    it('returns false when the user has another role besides kiosk', () => {
      const user = createUserWithRoles({ kiosk: true, registered: true });
      expect(isKioskOnly(user)).toBe(false);
    });

    it('returns false when the user has no kiosk role', () => {
      const user = createUserWithRoles({ admin: true });
      expect(isKioskOnly(user)).toBe(false);
    });

    it('returns false when the user has no roles at all', () => {
      const user = createUserWithRoles({});
      expect(isKioskOnly(user)).toBe(false);
    });

    it('returns false for an undefined user', () => {
      expect(isKioskOnly(undefined)).toBe(false);
    });
  });

  describe('shouldRedirectKiosk', () => {
    it('redirects a kiosk-only user once the app is ready', () => {
      expect(shouldRedirectKiosk(true, createUserWithRoles({ kiosk: true }))).toBe(true);
    });

    it('passes a kiosk-only user before the app is ready (offline cold start)', () => {
      expect(shouldRedirectKiosk(false, createUserWithRoles({ kiosk: true }))).toBe(false);
    });

    it('passes a member with more roles than kiosk', () => {
      expect(shouldRedirectKiosk(true, createUserWithRoles({ kiosk: true, registered: true }))).toBe(false);
    });

    it('passes when no user is loaded', () => {
      expect(shouldRedirectKiosk(true, undefined)).toBe(false);
    });
  });

  describe('isSensitiveFieldVisible', () => {
    it('grants memberAdmin a privileged-floored field (spec 1.19 D9 — the ssn/dob editor)', () => {
      const user = createUserWithRoles({ memberAdmin: true });
      expect(isSensitiveFieldVisible('privileged', user)).toBe(true);
    });

    it('grants memberAdmin an admin-floored field', () => {
      const user = createUserWithRoles({ memberAdmin: true });
      expect(isSensitiveFieldVisible('admin', user)).toBe(true);
    });

    it('still grants admin and privileged', () => {
      expect(isSensitiveFieldVisible('privileged', createUserWithRoles({ admin: true }))).toBe(true);
      expect(isSensitiveFieldVisible('privileged', createUserWithRoles({ privileged: true }))).toBe(true);
    });

    it('does not widen access for a plain registered user', () => {
      const user = createUserWithRoles({ registered: true });
      expect(isSensitiveFieldVisible('privileged', user)).toBe(false);
      expect(isSensitiveFieldVisible('admin', user)).toBe(false);
    });

    it('honours a permissive floor for a registered user', () => {
      const user = createUserWithRoles({ registered: true });
      expect(isSensitiveFieldVisible('registered', user)).toBe(true);
    });

    it('returns false for an undefined accessor and a non-memberAdmin user', () => {
      const user = createUserWithRoles({ registered: true });
      expect(isSensitiveFieldVisible(undefined, user)).toBe(false);
    });

    it('returns false for an undefined user', () => {
      expect(isSensitiveFieldVisible('privileged', undefined)).toBe(false);
    });
  });

  describe('isVaultFieldVisible (§A3 formula, not just the tenant floor)', () => {
    const scsFloors = { showDateOfBirth: 'registered', showTaxId: 'privileged', showDateOfDeath: 'privileged' } as const;
    const member = (personKey: string) => ({ ...createUserWithRoles({ registered: true }), personKey }) as UserModel;

    it('shows a member the dob of a person who shares it (Restricted + tenant floor registered)', () => {
      const person = { okey: 'pOther', usageDateOfBirth: PrivacyUsage.Restricted };
      expect(isVaultFieldVisible('dob', person, scsFloors, member('pMe'))).toBe(true);
    });

    it('hides the dob of a person who marked it Protected', () => {
      const person = { okey: 'pOther', usageDateOfBirth: PrivacyUsage.Protected };
      expect(isVaultFieldVisible('dob', person, scsFloors, member('pMe'))).toBe(false);
    });

    it('hides the dob from members when the tenant floor is privileged', () => {
      const person = { okey: 'pOther', usageDateOfBirth: PrivacyUsage.Restricted };
      expect(isVaultFieldVisible('dob', person, { showDateOfBirth: 'privileged' }, member('pMe'))).toBe(false);
    });

    it('always shows owners their own vault fields, whatever they chose', () => {
      const person = { okey: 'pMe', usageDateOfBirth: PrivacyUsage.Protected };
      expect(isVaultFieldVisible('dob', person, scsFloors, member('pMe'))).toBe(true);
      expect(isVaultFieldVisible('ssn', person, scsFloors, member('pMe'))).toBe(true);
    });

    it('shows memberAdmin every vault field (the authorized editor, D9)', () => {
      const person = { okey: 'pOther', usageDateOfBirth: PrivacyUsage.Protected };
      const admin = { ...createUserWithRoles({ memberAdmin: true }), personKey: 'pAdmin' } as UserModel;
      expect(isVaultFieldVisible('dob', person, scsFloors, admin)).toBe(true);
      expect(isVaultFieldVisible('ssn', person, scsFloors, admin)).toBe(true);
      expect(isVaultFieldVisible('dod', person, scsFloors, admin)).toBe(true);
    });

    it('keeps ssn and dod away from members regardless of the dob amendment', () => {
      const person = { okey: 'pOther', usageDateOfBirth: PrivacyUsage.Public };
      expect(isVaultFieldVisible('ssn', person, scsFloors, member('pMe'))).toBe(false);
      expect(isVaultFieldVisible('dod', person, scsFloors, member('pMe'))).toBe(false);
    });

    it('treats a legacy person doc without usage* as Restricted', () => {
      expect(isVaultFieldVisible('dob', { okey: 'pOther' }, scsFloors, member('pMe'))).toBe(true);
    });

    it('returns false without a user', () => {
      expect(isVaultFieldVisible('dob', { okey: 'pOther' }, scsFloors, undefined)).toBe(false);
    });
  });
});
describe('isUserOfTenant', () => {
  it('accepts a login whose user doc lists the app tenant', () => {
    expect(isUserOfTenant({ tenants: ['bkg'] }, 'bkg')).toBe(true);
  });

  it('refuses a login of another tenant (scs login in the bkg app, 2026-12-22)', () => {
    expect(isUserOfTenant({ tenants: ['scs'] }, 'bkg')).toBe(false);
  });

  it('refuses the operator outside its own app', () => {
    expect(isUserOfTenant({ tenants: ['bka'] }, 'scs')).toBe(false);
    expect(isUserOfTenant({ tenants: ['bka'] }, 'bka')).toBe(true);
  });

  it('refuses a doc without tenants, a missing doc and an empty tenant id', () => {
    expect(isUserOfTenant({ tenants: undefined as unknown as string[] }, 'bkg')).toBe(false);
    expect(isUserOfTenant({ tenants: [] }, 'bkg')).toBe(false);
    expect(isUserOfTenant(undefined, 'bkg')).toBe(false);
    expect(isUserOfTenant(null, 'bkg')).toBe(false);
    expect(isUserOfTenant({ tenants: ['bkg'] }, '')).toBe(false);
  });
});
