import { describe, expect, it, vi } from 'vitest';

const adminCheck = vi.hoisted(() => ({ refuse: false }));
vi.mock('@okr/shared-util-functions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@okr/shared-util-functions')>()),
  checkAppCheckToken: () => undefined,
  checkAuthentication: () => undefined,
  checkAdminRole: async () => {
    if (!adminCheck.refuse) return;
    const { HttpsError } = await import('firebase-functions/v2/https');
    throw new HttpsError('permission-denied', 'This operation requires the admin role.');
  },
  getCallerContext: async () => ({ tenantId: 'bka', isOperator: true }),
}));
vi.mock('firebase-admin/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/auth')>()),
  getAuth: () => ({ createCustomToken: async () => 'custom-token' }),
}));
// the admin-action log is broken: it must change neither the answer nor the refusal
const recordAdminAction = vi.hoisted(() => vi.fn(async () => { throw new Error('log down'); }));
vi.mock('../security/admin-action', () => ({ recordAdminAction }));

import { callerMaySendFor, handleCreateCustomToken, isBlockedSyntheticEmailChange, isLoginEmailChange, resetEnvelope, resetMailFields } from './index';

describe('admin-action logging never changes a handler\'s answer', () => {
  const request = { auth: { uid: 'admin1', token: {} }, data: { uid: 'u2' }, rawRequest: { headers: {}, ip: '203.0.113.5' } } as never;

  it('returns the custom token although the log throws', async () => {
    adminCheck.refuse = false;
    await expect(handleCreateCustomToken(request)).resolves.toEqual({ success: true, token: 'custom-token' });
    expect(recordAdminAction).toHaveBeenCalledWith(expect.objectContaining({ action: 'impersonate', byUid: 'admin1', targetUid: 'u2', tenantId: 'bka' }));
    expect(JSON.stringify(recordAdminAction.mock.calls)).not.toContain('custom-token');
  });

  it('throws the refusal unchanged although the log throws', async () => {
    adminCheck.refuse = true;
    recordAdminAction.mockClear();
    await expect(handleCreateCustomToken(request)).rejects.toMatchObject({ code: 'permission-denied' });
    expect(recordAdminAction).toHaveBeenCalledWith(expect.objectContaining({ action: 'impersonate', denied: true, targetUid: 'u2' }));
  });
});

function found(over: Record<string, unknown> = {}): { uid: string; data: Record<string, unknown> } {
  return { uid: 'uid1', data: { personKey: 'p1', loginId: 'max_mueller', ...over } };
}

describe('resetMailFields', () => {
  it('unknown Benutzername (no account found) bails out generically', () => {
    expect(resetMailFields(undefined, 'anna@example.ch')).toBeUndefined();
  });

  it('an account with no favourite email on file bails out generically', () => {
    expect(resetMailFields(found(), '')).toBeUndefined();
  });

  it('mails the favourite email, not the Auth account address', () => {
    expect(resetMailFields(found(), 'parent@example.ch')).toEqual({
      resetLoginId: 'max_mueller',
      recipients: ['parent@example.ch'],
    });
  });

  it('falls back to an empty Benutzername when the users doc has none', () => {
    expect(resetMailFields(found({ loginId: undefined }), 'anna@example.ch')).toEqual({
      resetLoginId: '',
      recipients: ['anna@example.ch'],
    });
  });
});

describe('resetEnvelope', () => {
  it('keeps only the first recipient, the one the link was generated for', () => {
    expect(resetEnvelope(['a@x.ch', 'b@x.ch'])).toEqual({ to: ['a@x.ch'], cc: undefined, bcc: undefined });
  });

  it('never carries cc or bcc', () => {
    const env = resetEnvelope(['a@x.ch']);
    expect(env.cc).toBeUndefined();
    expect(env.bcc).toBeUndefined();
  });
});

describe('callerMaySendFor', () => {
  it('allows the caller\'s own tenant', () => {
    expect(callerMaySendFor({ tenants: ['scs'] }, 'scs')).toBe(true);
  });

  it('allows a second tenant in the list, not only tenants[0]', () => {
    expect(callerMaySendFor({ tenants: ['scs', 'gss'] }, 'gss')).toBe(true);
  });

  it('refuses a foreign tenant', () => {
    expect(callerMaySendFor({ tenants: ['scs'] }, 'other')).toBe(false);
  });

  it('refuses a caller with no users doc', () => {
    expect(callerMaySendFor(undefined, 'scs')).toBe(false);
  });

  it('refuses a users doc without a tenants array', () => {
    expect(callerMaySendFor({ tenants: 'scs' }, 'scs')).toBe(false);
    expect(callerMaySendFor({}, 'scs')).toBe(false);
  });

  it('allows the operator for any tenant', () => {
    expect(callerMaySendFor({ tenants: ['bka'], roles: { admin: true } }, 'scs')).toBe(true);
  });

  it('does not let a non-admin bka member through', () => {
    expect(callerMaySendFor({ tenants: ['bka'], roles: {} }, 'scs')).toBe(false);
  });
});

describe('isBlockedSyntheticEmailChange', () => {
  const synthetic = 'max_mueller@login.seeclub.org';

  it('allows an edit that keeps a synthetic email unchanged', () => {
    expect(isBlockedSyntheticEmailChange(synthetic, synthetic)).toBe(false);
    expect(isBlockedSyntheticEmailChange(synthetic, ' MAX_MUELLER@LOGIN.SEECLUB.ORG ')).toBe(false);
  });

  it('refuses to move a synthetic account to another address', () => {
    expect(isBlockedSyntheticEmailChange(synthetic, 'anna@gmail.com')).toBe(true);
    expect(isBlockedSyntheticEmailChange(synthetic, 'max_m@login.seeclub.org')).toBe(true);
  });

  it('refuses to give a real account a synthetic address', () => {
    expect(isBlockedSyntheticEmailChange('anna@gmail.com', synthetic)).toBe(true);
  });

  it('leaves real-to-real email changes alone', () => {
    expect(isBlockedSyntheticEmailChange('anna@gmail.com', 'anna@bluewin.ch')).toBe(false);
    expect(isBlockedSyntheticEmailChange(undefined, 'anna@gmail.com')).toBe(false);
  });
});

describe('isLoginEmailChange', () => {
  it('a different address is a change', () => {
    expect(isLoginEmailChange('anna@example.ch', 'anna.mueller@example.ch')).toBe(true);
  });
  it('the same address in another case or with blanks is not', () => {
    expect(isLoginEmailChange('Anna@Example.ch', ' anna@example.ch ')).toBe(false);
  });
  it('a users doc without loginEmail yet is reconciled', () => {
    expect(isLoginEmailChange('', 'anna@example.ch')).toBe(true);
    expect(isLoginEmailChange(undefined, 'anna@example.ch')).toBe(true);
  });
  it('an empty new address never overwrites', () => {
    expect(isLoginEmailChange('anna@example.ch', '')).toBe(false);
    expect(isLoginEmailChange('anna@example.ch', undefined)).toBe(false);
  });
});
