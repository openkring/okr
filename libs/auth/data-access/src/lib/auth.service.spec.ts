import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { AlertController } from '@ionic/angular';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ signIn: vi.fn(), signOut: vi.fn(), setPersistence: vi.fn(), getDoc: vi.fn() }));
vi.mock('firebase/auth', async (original) => ({
  ...(await original<object>()), signInWithEmailAndPassword: mocks.signIn, signOut: mocks.signOut, setPersistence: mocks.setPersistence,
}));
vi.mock('firebase/firestore', async (original) => ({ ...(await original<object>()), doc: () => ({}), getDoc: mocks.getDoc }));

import { ActivityService } from '@okr/activity-data-access';
import { AUTH, ENV, FIRESTORE } from '@okr/shared-config';
import { FcmService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { AlertService } from '@okr/shared-util-angular';

import { AuthService } from './auth.service';
import { PasskeyService } from './passkey.service';

describe('AuthService.signInAfterPasswordSet', () => {
  const showToast = vi.fn();
  let service: AuthService;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.signOut.mockResolvedValue(undefined);
    const i18n = { translateAll: (keys: Record<string, string>) => Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, () => v])) };
    TestBed.configureTestingModule({
      providers: [
        { provide: AUTH, useValue: { currentUser: { uid: 'u1' } } },
        { provide: FIRESTORE, useValue: {} },
        { provide: ENV, useValue: { tenantId: 'kring' } },
        { provide: Router, useValue: {} },
        { provide: AlertController, useValue: {} },
        { provide: AlertService, useValue: { showToast } },
        { provide: ActivityService, useValue: { logAuth: vi.fn() } },
        { provide: PasskeyService, useValue: {} },
        { provide: FcmService, useValue: {} },
        { provide: I18nService, useValue: i18n },
      ],
    });
    service = TestBed.inject(AuthService);
  });

  afterEach(() => vi.restoreAllMocks());

  const userOf = (tenants: string[]) => mocks.getDoc.mockResolvedValue({ exists: () => true, data: () => ({ tenants }) });

  it('signs in a login of this tenant', async () => {
    userOf(['kring']);
    expect(await service.signInAfterPasswordSet('a@example.com', 'pw')).toBe(true);
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });

  it('refuses a login of another tenant and says why (KRING-14)', async () => {
    userOf(['bkg']);
    expect(await service.signInAfterPasswordSet('a@example.com', 'pw')).toBe(false);
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('login.wrongTenant'));
  });

  it('fails without a message of its own when the sign-in itself fails', async () => {
    mocks.signIn.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'auth/network-request-failed' }));
    expect(await service.signInAfterPasswordSet('a@example.com', 'pw')).toBe(false);
    expect(showToast).not.toHaveBeenCalled();
  });
});
