import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { Subject } from 'rxjs';
import type { UnrecoverableStateEvent, VersionEvent } from '@angular/service-worker';

// Mock Angular's inject and all Angular DI before importing the service
vi.mock('@angular/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@angular/core')>();
  return {
    ...actual,
    inject: vi.fn(),
  };
});

vi.mock('@ionic/angular', () => ({
  AlertController: class AlertController {},
  LoadingController: class LoadingController {},
}));

vi.mock('@angular/service-worker', () => ({
  SwUpdate: class SwUpdate {},
}));

vi.mock('firebase/firestore', () => ({
  doc: vi.fn(),
  onSnapshot: vi.fn(),
}));

vi.mock('@okr/shared-config', () => ({
  FIRESTORE: Symbol('FIRESTORE'),
  ENV: Symbol('ENV'),
}));

vi.mock('./platform.util', () => ({
  isBrowser: vi.fn(() => true),
  isNativePlatform: vi.fn(() => false),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: vi.fn(() => 'web'), isPluginAvailable: vi.fn(() => false) },
}));

vi.mock('@capawesome/capacitor-live-update', () => ({
  ErrorCode: { SyncInProgress: 'SYNC_IN_PROGRESS' },
  LiveUpdate: {
    ready: vi.fn(),
    sync: vi.fn(),
    reload: vi.fn(),
    getNextBundle: vi.fn(),
    getCurrentBundle: vi.fn(),
  },
}));

vi.mock('@capacitor/app', () => ({
  App: { addListener: vi.fn() },
}));

import { inject, PLATFORM_ID } from '@angular/core';
import { AlertController, LoadingController } from '@ionic/angular';
import { SwUpdate } from '@angular/service-worker';
import { ENV, FIRESTORE } from '@okr/shared-config';
import { I18nService } from '@okr/shared-i18n';
import { onSnapshot } from 'firebase/firestore';
import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import { LiveUpdate } from '@capawesome/capacitor-live-update';
import { isNativePlatform } from './platform.util';

import type { AppVersionConfig } from './version-check.service';
import { CURRENT_APP_VERSION, UNRECOVERABLE_RELOAD_KEY, VersionCheckService } from './version-check.service';

describe('VersionCheckService unrecoverable-state handling', () => {
  const mockAlertController = { create: vi.fn() };
  const mockLoadingController = { create: vi.fn() };
  // fresh per test (see makeService) so emissions never reach service instances of previous tests
  let unrecoverable: Subject<UnrecoverableStateEvent>;
  let mockSwUpdate: {
    isEnabled: boolean;
    versionUpdates: Subject<VersionEvent>;
    unrecoverable: Subject<UnrecoverableStateEvent>;
    checkForUpdate: ReturnType<typeof vi.fn>;
    activateUpdate: ReturnType<typeof vi.fn>;
  };

  function makeService(env: Record<string, string> = { appId: 'p13' }): { service: VersionCheckService; reloadSpy: ReturnType<typeof vi.spyOn> } {
    (inject as ReturnType<typeof vi.fn>).mockImplementation((token: unknown) => {
      if (token === AlertController) return mockAlertController;
      if (token === LoadingController) return mockLoadingController;
      if (token === SwUpdate) return mockSwUpdate;
      if (token === PLATFORM_ID) return 'browser';
      if (token === FIRESTORE) return {};
      if (token === ENV) return env;
      // the update alert resolves its labels through translateAll (main-bundle keys)
      if (token === I18nService) return { translateAll: (keys: Record<string, string>) =>
        Object.fromEntries(Object.keys(keys).map(k => [k, () => k])) };
      return undefined;
    });
    const service = new VersionCheckService();
    const reloadSpy = vi
      .spyOn(service as unknown as { reloadPage(): void }, 'reloadPage')
      .mockImplementation(() => undefined);
    service.checkVersion();
    return { service, reloadSpy };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    unrecoverable = new Subject<UnrecoverableStateEvent>();
    mockSwUpdate = {
      isEnabled: true,
      versionUpdates: new Subject<VersionEvent>(),
      unrecoverable,
      checkForUpdate: vi.fn().mockResolvedValue(false),
      activateUpdate: vi.fn().mockResolvedValue(true),
    };
  });

  it('reloads the page when the service worker reports an unrecoverable state', () => {
    const { reloadSpy } = makeService();
    unrecoverable.next({ type: 'UNRECOVERABLE_STATE', reason: 'Hash mismatch' });
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it('records the reload timestamp in sessionStorage', () => {
    makeService();
    unrecoverable.next({ type: 'UNRECOVERABLE_STATE', reason: 'Hash mismatch' });
    expect(Number(sessionStorage.getItem(UNRECOVERABLE_RELOAD_KEY))).toBeGreaterThan(0);
  });

  it('does not reload again within the loop-guard interval', () => {
    const { reloadSpy } = makeService();
    unrecoverable.next({ type: 'UNRECOVERABLE_STATE', reason: 'Hash mismatch' });
    unrecoverable.next({ type: 'UNRECOVERABLE_STATE', reason: 'Hash mismatch' });
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the service worker is disabled', () => {
    mockSwUpdate.isEnabled = false;
    const { reloadSpy } = makeService();
    unrecoverable.next({ type: 'UNRECOVERABLE_STATE', reason: 'Hash mismatch' });
    expect(reloadSpy).not.toHaveBeenCalled();
  });

  // Apps release on their own cadence, so the fleet-wide latestVersion is the wrong number to show
  // to an app that is behind (or ahead) of it — deployed[appId] wins when it is there.
  describe('getLatestVersion', () => {
    const setConfig = (service: VersionCheckService, config: AppVersionConfig) => {
      (service as unknown as { versionConfig?: AppVersionConfig }).versionConfig = config;
    };

    it('prefers the version deployed for this app', () => {
      const { service } = makeService();               // appId 'p13'
      setConfig(service, { minVersion: '7.0.0', latestVersion: '7.11.1', deployed: { scs: '7.11.1', p13: '7.12.0' } });
      expect(service.getLatestVersion()).toBe('7.12.0');
    });

    it('falls back to latestVersion when this app has no entry', () => {
      const { service } = makeService();
      setConfig(service, { minVersion: '7.0.0', latestVersion: '7.11.1', deployed: { scs: '7.11.1' } });
      expect(service.getLatestVersion()).toBe('7.11.1');
    });

    it('reads deployed by build id when set', () => {
      // the iOS portal serves tenant scs from the kring build (spec 1.179): its version is kring's
      const { service } = makeService({ appId: 'scs', buildId: 'kring' });
      setConfig(service, { minVersion: '7.0.0', latestVersion: '7.11.1', deployed: { kring: '7.70.0', scs: '7.60.0' } });
      expect(service.getLatestVersion()).toBe('7.70.0');
    });

    it('falls back to latestVersion when there is no deployed map at all', () => {
      const { service } = makeService();
      setConfig(service, { minVersion: '7.0.0', latestVersion: '7.11.1' });
      expect(service.getLatestVersion()).toBe('7.11.1');
    });

    // `deployed.<appId>` is set by hand AFTER the hosting deploy, so a client can get
    // VERSION_READY while the doc still names the version it is already running.
    describe('the update prompt', () => {
      const promptMessage = async (configured: string, appData?: Record<string, string>): Promise<string> => {
        const { service } = makeService();
        setConfig(service, { minVersion: '7.0.0', latestVersion: configured, deployed: { p13: configured } });
        mockAlertController.create.mockResolvedValue({
          present: vi.fn(), onWillDismiss: vi.fn().mockResolvedValue({ role: 'cancel' }),
        });
        mockSwUpdate.versionUpdates.next(
          { type: 'VERSION_READY', latestVersion: { hash: 'h', appData } } as unknown as VersionEvent);
        await vi.waitFor(() => expect(mockAlertController.create).toHaveBeenCalled());
        return mockAlertController.create.mock.calls[0][0].message;
      };

      it('does not quote a configured version that is not newer than the running one', async () => {
        expect(await promptMessage(CURRENT_APP_VERSION)).toBe('message');
      });

      it('quotes the configured version when it really is newer', async () => {
        expect(await promptMessage('99.0.0')).toBe('messageWithVersion');
      });

      it('prefers the incoming build version from the ngsw manifest over the lagging doc', async () => {
        expect(await promptMessage(CURRENT_APP_VERSION, { version: '99.0.0' })).toBe('messageWithVersion');
      });
    });
  });

  // The Release menu row mirrors the download: bar while downloading, install when ready,
  // red retry icon when the download failed.
  describe('updateState', () => {
    const emit = (evt: Record<string, unknown>) => mockSwUpdate.versionUpdates.next(evt as unknown as VersionEvent);

    beforeEach(() => {
      mockAlertController.create.mockResolvedValue({
        present: vi.fn(), onWillDismiss: vi.fn().mockResolvedValue({ role: 'cancel' }),
      });
    });

    it('starts idle', () => {
      expect(makeService().service.updateState()).toBe('idle');
    });

    it('is downloading once a new version is detected', () => {
      const { service } = makeService();
      emit({ type: 'VERSION_DETECTED', version: { hash: 'h' } });
      expect(service.updateState()).toBe('downloading');
    });

    it('is ready with the incoming version once it is downloaded', () => {
      const { service } = makeService();
      emit({ type: 'VERSION_DETECTED', version: { hash: 'h' } });
      emit({ type: 'VERSION_READY', latestVersion: { hash: 'h', appData: { version: '99.0.0' } } });
      expect(service.updateState()).toBe('ready');
      expect(service.incomingVersion()).toBe('99.0.0');
    });

    it('is failed when the installation fails', () => {
      const { service } = makeService();
      emit({ type: 'VERSION_DETECTED', version: { hash: 'h' } });
      emit({ type: 'VERSION_INSTALLATION_FAILED', version: { hash: 'h' }, error: 'boom' });
      expect(service.updateState()).toBe('failed');
    });

    it('retries the download immediately, bypassing the foreground throttle', async () => {
      const { service } = makeService();
      emit({ type: 'VERSION_INSTALLATION_FAILED', version: { hash: 'h' }, error: 'boom' });
      mockSwUpdate.checkForUpdate.mockClear();
      const retry = service.retryUpdate();
      expect(service.updateState()).toBe('downloading');
      await retry;
      expect(mockSwUpdate.checkForUpdate).toHaveBeenCalledTimes(1);
    });

    it('returns to idle when the retry finds nothing to download', async () => {
      const { service } = makeService();
      emit({ type: 'VERSION_INSTALLATION_FAILED', version: { hash: 'h' }, error: 'boom' });
      mockSwUpdate.checkForUpdate.mockResolvedValue(false);
      await service.retryUpdate();
      expect(service.updateState()).toBe('idle');
    });

    it('stays failed when the retry fails again', async () => {
      const { service } = makeService();
      emit({ type: 'VERSION_INSTALLATION_FAILED', version: { hash: 'h' }, error: 'boom' });
      mockSwUpdate.checkForUpdate.mockImplementation(async () => {
        emit({ type: 'VERSION_INSTALLATION_FAILED', version: { hash: 'h' }, error: 'boom' });
        return false;
      });
      await service.retryUpdate();
      expect(service.updateState()).toBe('failed');
    });

    it('is failed when the retry check itself rejects', async () => {
      const { service } = makeService();
      emit({ type: 'VERSION_INSTALLATION_FAILED', version: { hash: 'h' }, error: 'boom' });
      mockSwUpdate.checkForUpdate.mockRejectedValue(new Error('offline'));
      await service.retryUpdate();
      expect(service.updateState()).toBe('failed');
    });

    it('activates the downloaded version and reloads on install', async () => {
      const { service, reloadSpy } = makeService();
      await service.installUpdate();
      expect(mockSwUpdate.activateUpdate).toHaveBeenCalledTimes(1);
      expect(reloadSpy).toHaveBeenCalledTimes(1);
    });
  });

  // An old build left open across a release loads the new i18n files from their fixed URLs;
  // a removed key then comes back missing (SCS-JP/JQ/JR). The check moves the client instead.
  describe('recoverFromI18nSkew', () => {
    const serveManifest = (body: unknown, ok = true) =>
      vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok, json: () => Promise.resolve(body) } as Response);

    afterEach(() => vi.restoreAllMocks());

    it('updates and reloads when the live deploy is a different build', async () => {
      const fetchSpy = serveManifest({ appData: { version: '999.0.0' } });
      mockSwUpdate.checkForUpdate.mockResolvedValue(true);
      const { service, reloadSpy } = makeService();
      await expect(service.recoverFromI18nSkew()).resolves.toBe(true);
      expect(String(fetchSpy.mock.calls[0][0])).toContain('/ngsw.json?ngsw-bypass=true');
      expect(mockSwUpdate.activateUpdate).toHaveBeenCalledTimes(1);
      expect(reloadSpy).toHaveBeenCalledTimes(1);
    });

    it('reports (returns false) when the live deploy is this build', async () => {
      serveManifest({ appData: { version: CURRENT_APP_VERSION } });
      const { service, reloadSpy } = makeService();
      await expect(service.recoverFromI18nSkew()).resolves.toBe(false);
      expect(reloadSpy).not.toHaveBeenCalled();
    });

    it('reports when there is no manifest (dev server, native shell)', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, json: () => Promise.reject(new SyntaxError('html')) } as unknown as Response);
      const { service, reloadSpy } = makeService();
      await expect(service.recoverFromI18nSkew()).resolves.toBe(false);
      expect(reloadSpy).not.toHaveBeenCalled();
    });

    it('reports when offline', async () => {
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
      const { service } = makeService();
      await expect(service.recoverFromI18nSkew()).resolves.toBe(false);
    });

    it('asks the server once for a burst of missing keys', async () => {
      const fetchSpy = serveManifest({ appData: { version: CURRENT_APP_VERSION } });
      const { service } = makeService();
      await Promise.all([service.recoverFromI18nSkew(), service.recoverFromI18nSkew(), service.recoverFromI18nSkew()]);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('reports instead of reloading again right after an automatic reload', async () => {
      serveManifest({ appData: { version: '999.0.0' } });
      sessionStorage.setItem(UNRECOVERABLE_RELOAD_KEY, String(Date.now()));
      const { service, reloadSpy } = makeService();
      await expect(service.recoverFromI18nSkew()).resolves.toBe(false);
      expect(reloadSpy).not.toHaveBeenCalled();
    });
  });

  // The AOC «Update erzwingen» card: a person asks, so no throttle and no loop guard.
  describe('upgradeNow', () => {
    const serveManifest = (version: string) =>
      vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, json: () => Promise.resolve({ appData: { version } }) } as Response);
    const spyReset = (service: VersionCheckService) => vi
      .spyOn(service as unknown as { resetServiceWorker(): Promise<void> }, 'resetServiceWorker')
      .mockResolvedValue(undefined);

    afterEach(() => vi.restoreAllMocks());

    it('activates the version the service worker has and reloads', async () => {
      serveManifest('999.0.0');
      const { service, reloadSpy } = makeService();
      const reset = spyReset(service);
      await expect(service.upgradeNow()).resolves.toEqual({ reloading: true, liveVersion: '999.0.0' });
      expect(mockSwUpdate.checkForUpdate).toHaveBeenCalled();
      expect(reset).not.toHaveBeenCalled();
      expect(reloadSpy).toHaveBeenCalledTimes(1);
    });

    it('resets a stuck service worker when the live build differs but nothing activates', async () => {
      serveManifest('999.0.0');
      mockSwUpdate.activateUpdate.mockResolvedValue(false);
      const { service, reloadSpy } = makeService();
      const reset = spyReset(service);
      await expect(service.upgradeNow()).resolves.toEqual({ reloading: true, liveVersion: '999.0.0' });
      expect(reset).toHaveBeenCalledTimes(1);
      expect(reloadSpy).toHaveBeenCalledTimes(1);
    });

    it('does nothing when this build is the live one', async () => {
      serveManifest(CURRENT_APP_VERSION);
      mockSwUpdate.activateUpdate.mockResolvedValue(false);
      const { service, reloadSpy } = makeService();
      const reset = spyReset(service);
      await expect(service.upgradeNow()).resolves.toEqual({ reloading: false, liveVersion: CURRENT_APP_VERSION });
      expect(reset).not.toHaveBeenCalled();
      expect(reloadSpy).not.toHaveBeenCalled();
    });

    it('ignores the loop guard of automatic reloads', async () => {
      serveManifest('999.0.0');
      sessionStorage.setItem(UNRECOVERABLE_RELOAD_KEY, String(Date.now()));
      const { service, reloadSpy } = makeService();
      spyReset(service);
      await service.upgradeNow();
      expect(reloadSpy).toHaveBeenCalledTimes(1);
    });
  });
  // Spec 1.194: store builds never see the service worker, so they read the `native` floor instead.
  describe('native force-update', () => {
    type Alert = { present: ReturnType<typeof vi.fn>; dismiss: ReturnType<typeof vi.fn>; onDidDismiss: ReturnType<typeof vi.fn> };
    let alerts: Alert[];
    let pushConfig: (config: AppVersionConfig) => void;
    const below = (extra: Partial<{ storeUrl: string }> = {}): AppVersionConfig => ({
      minVersion: '1.0.0', latestVersion: '1.0.0', native: { p13: { android: { minVersion: '999.0.0', ...extra } } },
    });

    beforeEach(() => {
      vi.mocked(isNativePlatform).mockReturnValue(true);
      vi.mocked(Capacitor.getPlatform).mockReturnValue('android');
      mockSwUpdate.isEnabled = false;               // ngsw is off on native
      alerts = [];
      mockAlertController.create.mockImplementation(async () => {
        const alert: Alert = { present: vi.fn(), dismiss: vi.fn(), onDidDismiss: vi.fn(() => new Promise(() => undefined)) };
        alerts.push(alert);
        return alert;
      });
      vi.mocked(onSnapshot).mockImplementation(((_ref: unknown, next: (snap: { data(): unknown }) => void) => {
        pushConfig = (config) => next({ data: () => config });
        return () => undefined;
      }) as unknown as typeof onSnapshot);
    });

    afterEach(() => {
      vi.mocked(isNativePlatform).mockReturnValue(false);
      vi.mocked(Capacitor.getPlatform).mockReturnValue('web');
    });

    it('shows a blocking alert with a store button when the build is below the floor', async () => {
      const { service } = makeService();
      const openStore = vi.spyOn(service as unknown as { openStore(url: string): void }, 'openStore')
        .mockImplementation(() => undefined);
      pushConfig(below({ storeUrl: 'https://play.google.com/store/apps/details?id=org.bkaiser.p13' }));
      await vi.waitFor(() => expect(alerts[0]?.present).toHaveBeenCalled());
      const options = mockAlertController.create.mock.calls[0][0];
      expect(options.backdropDismiss).toBe(false);
      expect(options.message).toBe('nativeMessage');
      expect(options.buttons).toHaveLength(1);
      expect(options.buttons[0].handler()).toBe(false);   // the alert stays up after opening the store
      expect(openStore).toHaveBeenCalledWith('https://play.google.com/store/apps/details?id=org.bkaiser.p13');
    });

    it('shows the no-link text and no button when the floor has no store url', async () => {
      makeService();
      pushConfig(below());
      await vi.waitFor(() => expect(alerts[0]?.present).toHaveBeenCalled());
      const options = mockAlertController.create.mock.calls[0][0];
      expect(options.message).toBe('nativeMessageNoLink');
      expect(options.buttons).toEqual([]);
    });

    it('does not stack a second alert on the next snapshot or resume', async () => {
      makeService();
      pushConfig(below());
      pushConfig(below());
      await vi.waitFor(() => expect(alerts[0]?.present).toHaveBeenCalled());
      const calls = vi.mocked(App.addListener).mock.calls as unknown as [string, () => void][];
      const resume = calls.find(([event]) => event === 'resume')?.[1] as () => void;
      resume();
      await Promise.resolve();
      expect(mockAlertController.create).toHaveBeenCalledTimes(1);
    });

    it('dismisses the alert live when the floor is lifted', async () => {
      makeService();
      pushConfig(below());
      await vi.waitFor(() => expect(alerts[0]?.present).toHaveBeenCalled());
      pushConfig({ minVersion: '1.0.0', latestVersion: '1.0.0' });
      await vi.waitFor(() => expect(alerts[0].dismiss).toHaveBeenCalled());
    });

    it('does nothing at or above the floor, or on another platform', async () => {
      makeService();
      pushConfig({ minVersion: '1.0.0', latestVersion: '1.0.0', native: { p13: { android: { minVersion: '1.0.0' }, ios: { minVersion: '999.0.0' } } } });
      await Promise.resolve();
      expect(mockAlertController.create).not.toHaveBeenCalled();
    });

    it('does nothing in a browser whatever the floor says', async () => {
      vi.mocked(isNativePlatform).mockReturnValue(false);
      makeService();
      pushConfig(below());
      await Promise.resolve();
      expect(mockAlertController.create).not.toHaveBeenCalled();
      expect(App.addListener).not.toHaveBeenCalled();
    });
  });

  // A build below minVersion updates behind a blocking overlay at startup instead of running
  // until the background download is done (KWA-9/A/B); newer builds keep the quiet update.
  describe('forced update below minVersion', () => {
    let pushConfig: (config: AppVersionConfig) => void;
    let loading: { present: ReturnType<typeof vi.fn>; dismiss: ReturnType<typeof vi.fn> };
    const floor = (minVersion: string): AppVersionConfig => ({ minVersion, latestVersion: '999.0.0' });
    const serveManifest = (version: string) =>
      vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, json: () => Promise.resolve({ appData: { version } }) } as Response);

    beforeEach(() => {
      loading = { present: vi.fn(), dismiss: vi.fn() };
      mockLoadingController.create.mockResolvedValue(loading);
      vi.mocked(onSnapshot).mockImplementation(((_ref: unknown, next: (snap: { data(): unknown }) => void) => {
        pushConfig = (config) => next({ data: () => config });
        return () => undefined;
      }) as unknown as typeof onSnapshot);
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it('updates and reloads behind an overlay when the build is below the floor', async () => {
      serveManifest('999.0.0');
      mockSwUpdate.checkForUpdate.mockResolvedValue(true);
      const { reloadSpy } = makeService();
      pushConfig(floor('999.0.0'));
      await vi.waitFor(() => expect(reloadSpy).toHaveBeenCalledTimes(1));
      expect(mockLoadingController.create).toHaveBeenCalledWith(expect.objectContaining({ backdropDismiss: false }));
      expect(loading.present).toHaveBeenCalled();
      expect(mockSwUpdate.activateUpdate).toHaveBeenCalled();
      expect(loading.dismiss).not.toHaveBeenCalled();
    });

    it('leaves a build at or above the floor to the background update', async () => {
      const fetchSpy = serveManifest('999.0.0');
      const { reloadSpy } = makeService();
      pushConfig(floor(CURRENT_APP_VERSION));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(mockLoadingController.create).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(reloadSpy).not.toHaveBeenCalled();
    });

    it('runs once per page load, however often the config changes', async () => {
      mockSwUpdate.activateUpdate.mockResolvedValue(false);
      serveManifest(CURRENT_APP_VERSION);       // nothing newer live: gives up without reloading
      makeService();
      pushConfig(floor('999.0.0'));
      await vi.waitFor(() => expect(loading.dismiss).toHaveBeenCalled());
      pushConfig(floor('999.0.1'));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(mockLoadingController.create).toHaveBeenCalledTimes(1);
    });

    it('does not start again right after an automatic reload', async () => {
      sessionStorage.setItem(UNRECOVERABLE_RELOAD_KEY, String(Date.now()));
      const { reloadSpy } = makeService();
      pushConfig(floor('999.0.0'));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(mockLoadingController.create).not.toHaveBeenCalled();
      expect(reloadSpy).not.toHaveBeenCalled();
    });

    it('drops the overlay and prompts when the update takes too long', async () => {
      vi.useFakeTimers();
      serveManifest('999.0.0');
      mockSwUpdate.checkForUpdate.mockImplementation(() => new Promise(() => undefined)); // slow network
      mockAlertController.create.mockResolvedValue({
        present: vi.fn(), onWillDismiss: () => new Promise(() => undefined),
      });
      makeService();
      pushConfig(floor('999.0.0'));
      await vi.advanceTimersByTimeAsync(0);
      // the download finishes behind the overlay: no alert on top of it
      mockSwUpdate.versionUpdates.next(
        { type: 'VERSION_READY', latestVersion: { hash: 'h', appData: { version: '999.0.0' } } } as unknown as VersionEvent);
      await vi.advanceTimersByTimeAsync(0);
      expect(mockAlertController.create).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(loading.dismiss).toHaveBeenCalled();
      expect(mockAlertController.create).toHaveBeenCalledWith(expect.objectContaining({ backdropDismiss: false }));
    });

    it('does nothing in a store build without the Live Update plugin, where the store floor applies', async () => {
      vi.mocked(isNativePlatform).mockReturnValue(true);
      makeService();
      pushConfig(floor('999.0.0'));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(mockLoadingController.create).not.toHaveBeenCalled();
      vi.mocked(isNativePlatform).mockReturnValue(false);
    });
  });

  // spec 1.10 §9.3 and §15.7: the native app with Capawesome Live Updates
  describe('Live Updates', () => {
    let pushConfig: (config: AppVersionConfig) => void;
    let loading: { present: ReturnType<typeof vi.fn>; dismiss: ReturnType<typeof vi.fn> };
    const floor = (minVersion: string, nativeFloor?: string): AppVersionConfig => ({
      minVersion, latestVersion: '999.0.0',
      ...(nativeFloor ? { native: { p13: { android: { minVersion: nativeFloor } } } } : {}),
    });
    const bundles = (next: string | null, current: string | null) => {
      vi.mocked(LiveUpdate.getNextBundle).mockResolvedValue({ bundleId: next });
      vi.mocked(LiveUpdate.getCurrentBundle).mockResolvedValue({ bundleId: current });
    };

    beforeEach(() => {
      vi.mocked(isNativePlatform).mockReturnValue(true);
      vi.mocked(Capacitor.getPlatform).mockReturnValue('android');
      vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(true);
      mockSwUpdate.isEnabled = false;               // ngsw is off on native
      vi.mocked(LiveUpdate.ready).mockResolvedValue({ currentBundleId: null, previousBundleId: null, rollback: false });
      vi.mocked(LiveUpdate.sync).mockResolvedValue({ nextBundleId: null });
      vi.mocked(LiveUpdate.reload).mockResolvedValue(undefined);
      bundles(null, null);
      loading = { present: vi.fn(), dismiss: vi.fn() };
      mockLoadingController.create.mockResolvedValue(loading);
      mockAlertController.create.mockResolvedValue({
        present: vi.fn(), dismiss: vi.fn(), onDidDismiss: () => new Promise(() => undefined),
      });
      vi.mocked(onSnapshot).mockImplementation(((_ref: unknown, next: (snap: { data(): unknown }) => void) => {
        pushConfig = (config) => next({ data: () => config });
        return () => undefined;
      }) as unknown as typeof onSnapshot);
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.mocked(isNativePlatform).mockReturnValue(false);
      vi.mocked(Capacitor.getPlatform).mockReturnValue('web');
      vi.mocked(Capacitor.isPluginAvailable).mockReturnValue(false);
    });

    it('confirms the running bundle at startup so it is not rolled back', async () => {
      makeService();
      await vi.waitFor(() => expect(LiveUpdate.ready).toHaveBeenCalledTimes(1));
    });

    it('does not call the plugin in a browser', async () => {
      vi.mocked(isNativePlatform).mockReturnValue(false);
      makeService();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(LiveUpdate.ready).not.toHaveBeenCalled();
    });

    it('leaves a web layer at or above the floor to the background update', async () => {
      makeService();
      pushConfig(floor(CURRENT_APP_VERSION));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(LiveUpdate.sync).not.toHaveBeenCalled();
      expect(mockLoadingController.create).not.toHaveBeenCalled();
    });

    it('below the floor fetches the newest bundle behind the overlay and switches to it', async () => {
      bundles('b-new', null);
      makeService();
      pushConfig(floor('999.0.0'));
      await vi.waitFor(() => expect(LiveUpdate.reload).toHaveBeenCalledTimes(1));
      expect(mockLoadingController.create).toHaveBeenCalledWith(expect.objectContaining({ backdropDismiss: false }));
      expect(vi.mocked(LiveUpdate.ready).mock.invocationCallOrder[0])
        .toBeLessThan(vi.mocked(LiveUpdate.sync).mock.invocationCallOrder[0]);
      expect(loading.dismiss).not.toHaveBeenCalled();
    });

    it('drops the overlay without reloading when the channel has nothing newer', async () => {
      bundles('b-1', 'b-1');
      makeService();
      pushConfig(floor('999.0.0'));
      await vi.waitFor(() => expect(loading.dismiss).toHaveBeenCalled());
      expect(LiveUpdate.reload).not.toHaveBeenCalled();
    });

    it('waits for a background sync that is already running, then uses what it set', async () => {
      vi.useFakeTimers();
      vi.mocked(LiveUpdate.sync)
        .mockRejectedValueOnce({ code: 'SYNC_IN_PROGRESS' })
        .mockResolvedValueOnce({ nextBundleId: null });
      bundles('b-new', null);
      makeService();
      pushConfig(floor('999.0.0'));
      await vi.advanceTimersByTimeAsync(1000);
      await vi.waitFor(() => expect(LiveUpdate.reload).toHaveBeenCalledTimes(1));
      expect(LiveUpdate.sync).toHaveBeenCalledTimes(2);
    });

    it('drops the overlay when the update fails', async () => {
      vi.mocked(LiveUpdate.sync).mockRejectedValue({ code: 'REQUEST_FAILED' });
      makeService();
      pushConfig(floor('999.0.0'));
      await vi.waitFor(() => expect(loading.dismiss).toHaveBeenCalled());
      expect(LiveUpdate.reload).not.toHaveBeenCalled();
    });

    it('holds the native store dialog back until the overlay is over', async () => {
      bundles('b-1', 'b-1');                        // nothing newer: the store dialog follows
      makeService();
      pushConfig(floor('999.0.0', '999.0.0'));
      await vi.waitFor(() => expect(loading.dismiss).toHaveBeenCalled());
      await vi.waitFor(() => expect(mockAlertController.create).toHaveBeenCalledTimes(1));
      expect(mockLoadingController.create.mock.invocationCallOrder[0])
        .toBeLessThan(mockAlertController.create.mock.invocationCallOrder[0]);
    });
  });
});
