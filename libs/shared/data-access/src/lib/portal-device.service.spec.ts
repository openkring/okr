import { Injector, runInInjectionContext } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { initializeAuth, ensureAppCheckFor, captureMessage } = vi.hoisted(() => ({
  initializeAuth: vi.fn(), ensureAppCheckFor: vi.fn(), captureMessage: vi.fn(),
}));

vi.mock('@sentry/angular', () => ({ captureMessage }));
vi.mock('firebase/app', () => ({ getApps: () => [], initializeApp: (_: unknown, name: string) => ({ name }) }));
vi.mock('firebase/auth', () => ({ initializeAuth, getAuth: vi.fn(), signOut: vi.fn() }));
vi.mock('firebase/functions', () => ({ getFunctions: vi.fn(), httpsCallable: vi.fn() }));
vi.mock('@okr/shared-config', () => ({
  ENV: 'ENV', activeFirebaseApp: vi.fn(), authPersistence: () => [], readSavedTenantIds: () => [], ensureAppCheckFor,
  firebaseSessionKey: (apiKey: string, name: string) => `firebase:authUser:${apiKey}:${name}`,
}));

const { PortalDeviceService } = await import('./portal-device.service');

const ENVIRONMENT = { tenantMode: 'runtime', tenantId: 'scs', firebase: { apiKey: 'k' } };

function createService() {
  const injector = Injector.create({ providers: [{ provide: 'ENV', useValue: ENVIRONMENT }] });
  return runInInjectionContext(injector, () => new PortalDeviceService());
}

const signedInAuth = { authStateReady: () => Promise.resolve(), currentUser: { uid: 'u1' } };

describe('PortalDeviceService: opening the login of another tenant', () => {
  beforeEach(() => {
    initializeAuth.mockReset().mockReturnValue(signedInAuth);
    ensureAppCheckFor.mockReset().mockResolvedValue(undefined);
    captureMessage.mockReset();
  });

  describe('the diagnostic report', () => {
    const stubStoredLogins = (...keys: string[]) => vi.stubGlobal('localStorage', {
      length: keys.length, key: (i: number) => keys[i] ?? null, getItem: (k: string) => (keys.includes(k) ? '{}' : null),
    });

    afterEach(() => vi.unstubAllGlobals());

    it('says which logins are stored and whether the other one was restored', async () => {
      stubStoredLogins('firebase:authUser:k:sc7', 'okr.other');

      await createService().hasSession('sc7');

      await vi.waitFor(() => expect(captureMessage).toHaveBeenCalledWith('portal saved login: sc7', expect.objectContaining({
        extra: expect.objectContaining({
          tenantId: 'sc7', check: 'ok', signedIn: true, storedBefore: ['sc7'], matchBefore: true, matchAfter: true,
        }),
      })));
    });

    it('tells a login stored under another API key from one this build can find', async () => {
      stubStoredLogins('firebase:authUser:old:bka');
      initializeAuth.mockReturnValue({ ...signedInAuth, currentUser: null });

      await createService().hasSession('bka');

      await vi.waitFor(() => expect(captureMessage).toHaveBeenCalledWith('portal saved login: bka', expect.objectContaining({
        extra: expect.objectContaining({ signedIn: false, storedBefore: ['bka'], matchBefore: false, matchAfter: false }),
      })));
    });

    // Sentry drops an event with the same message as the previous one; the fingerprint keeps one issue.
    it('sends a distinct message per tenant, grouped in one issue', async () => {
      const service = createService();

      await Promise.all([service.hasSession('sc7'), service.hasSession('bka')]);

      await vi.waitFor(() => expect(captureMessage).toHaveBeenCalledTimes(2));
      expect(new Set(captureMessage.mock.calls.map(([message]) => message)).size).toBe(2);
      for (const [, context] of captureMessage.mock.calls) expect(context.fingerprint).toEqual(['portal-saved-login']);
    });
  });

  it('attests the tenant app with App Check before Auth restores the login', async () => {
    await expect(createService().hasSession('sc7')).resolves.toBe(true);

    expect(ensureAppCheckFor).toHaveBeenCalledWith({ name: 'sc7' }, ENVIRONMENT);
    expect(ensureAppCheckFor.mock.invocationCallOrder[0]).toBeLessThan(initializeAuth.mock.invocationCallOrder[0]);
  });

  // Firebase deletes a stored login when the server refuses its check, so never open it unattested.
  it('leaves the login untouched without an App Check token, and tries again next time', async () => {
    const service = createService();
    ensureAppCheckFor.mockRejectedValueOnce(new Error('attestation failed'));

    await expect(service.hasSession('sc7')).resolves.toBe(false);
    expect(initializeAuth).not.toHaveBeenCalled();

    await expect(service.hasSession('sc7')).resolves.toBe(true);
  });

  it('opens a tenant once when asked twice at the same time', async () => {
    const service = createService();

    await Promise.all([service.hasSession('sc7'), service.hasSession('sc7')]);

    expect(initializeAuth).toHaveBeenCalledTimes(1);
  });
});
