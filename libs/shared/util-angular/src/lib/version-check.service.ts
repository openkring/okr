import { inject, Injectable, PLATFORM_ID, computed, signal } from '@angular/core';
import { isBrowser, isNativePlatform } from './platform.util';
import { AlertController, LoadingController } from '@ionic/angular';
import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import { SwUpdate } from '@angular/service-worker';
import { doc, onSnapshot } from 'firebase/firestore';
import { ErrorCode, LiveUpdate } from '@capawesome/capacitor-live-update';

import { ENV, FIRESTORE } from '@okr/shared-config';
import { I18nService, setI18nSkewCheck } from '@okr/shared-i18n';
import { convertDateFormatToString, DateFormat, fill } from '@okr/shared-util-core';

// The one place that reads the monorepo version; everything else imports CURRENT_APP_VERSION.
// eslint-disable-next-line @nx/enforce-module-boundaries -- root package.json is data, not the root project's code
import packageJson from '../../../../../package.json';
import { compareAppVersions, forcedUpdateChannel, NativeVersionMap, nativeUpdateRequired, webUpdateForced } from './app-version.util';

/** The version of this build (the monorepo version). */
export const CURRENT_APP_VERSION: string = packageJson.version;
/** The day this version was released (yyyy-mm-dd), stamped into package.json by the release script's bump. */
export const CURRENT_APP_RELEASE_DATE: string = (packageJson as { releaseDate?: string }).releaseDate ?? '';

export interface AppVersionConfig {
  minVersion: string;
  latestVersion: string;
  forceUpdate?: boolean;
  /**
   * What is actually live per app, keyed by `environment.appId` ('scs', 'p13', …).
   *
   * Apps deploy on their own cadence out of one monorepo version, so `latestVersion` — a single
   * number for the whole fleet — names a build that may never have been deployed to *this* app.
   * The map is display truth; `latestVersion` stays as the fallback for installations that don't
   * maintain it. `minVersion`/`forceUpdate` deliberately stay global: only raise `minVersion` to a
   * version that has been deployed to every app, or you force clients toward a build they cannot get.
   */
  deployed?: Record<string, string>;
  /** Journal writes need at least this app version; older builds may still read (spec 1.126 §6.4). */
  journalWriteMinVersion?: string;
  /**
   * Native force-update floor per app and platform (spec 1.194). Native apps never see the service
   * worker, so `minVersion`/`forceUpdate` above cannot reach them; this can. Only raise a floor to a
   * build that is live on that store track for every member — above it, members are locked out.
   */
  native?: NativeVersionMap;
}

/**
 * Where the service worker is with the next version, as the Release menu row shows it:
 * `downloading` (indeterminate bar — ngsw reports no byte progress), `ready` (tap installs),
 * `failed` (red retry icon).
 */
export type AppUpdateState = 'idle' | 'downloading' | 'ready' | 'failed';

export const AppVersionCollection = 'app-version';  // same for collection and document id

/** How often to ask the service worker to check the server for a new deployment. */
const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000; // 30 minutes

/**
 * Minimum spacing between checks triggered by foreground/visibility events, so
 * rapid tab/app switches don't hammer the server with hash-manifest requests.
 */
const MIN_FOREGROUND_CHECK_INTERVAL_MS = 60 * 1000; // 1 minute

/**
 * sessionStorage key recording when we last auto-reloaded because the service
 * worker declared its state unrecoverable (see handleUnrecoverableState).
 */
export const UNRECOVERABLE_RELOAD_KEY = 'okr-unrecoverable-reload-at';

/** Never auto-reload twice within this window — guards against a reload loop. */
const UNRECOVERABLE_RELOAD_MIN_INTERVAL_MS = 60 * 1000; // 1 minute

/** A burst of missing i18n keys asks the server for its version at most once in this window. */
const I18N_SKEW_CHECK_INTERVAL_MS = 60 * 1000; // 1 minute

/** How long a build below minVersion waits behind the «loading» overlay for its update. */
const FORCED_UPDATE_TIMEOUT_MS = 20 * 1000; // 20 seconds

/** How long to wait before asking Live Updates again while its own background sync is running. */
const LIVE_UPDATE_SYNC_RETRY_MS = 1000;

@Injectable({ providedIn: 'root' })
export class VersionCheckService {
  private readonly alertController = inject(AlertController);
  private readonly loadingController = inject(LoadingController);
  // Main-bundle keys (no scope): they are in memory at startup, which this service needs.
  private readonly updateI18n = inject(I18nService).translateAll({
    header: '@appUpdate.header', message: '@appUpdate.message',
    messageWithVersion: '@appUpdate.messageWithVersion', now: '@appUpdate.now', later: '@appUpdate.later',
    menuReady: '@appUpdate.menuReady', menuReadyNoVersion: '@appUpdate.menuReadyNoVersion',
    menuDownloading: '@appUpdate.menuDownloading', menuRetry: '@appUpdate.menuRetry',
    nativeHeader: '@appUpdate.nativeHeader', nativeMessage: '@appUpdate.nativeMessage',
    nativeMessageNoLink: '@appUpdate.nativeMessageNoLink', nativeButton: '@appUpdate.nativeButton',
    forcedLoading: '@appUpdate.forcedLoading',
  });
  private readonly platformId = inject(PLATFORM_ID);
  private readonly swUpdate = inject(SwUpdate);
  public readonly firestore = inject(FIRESTORE);

  /** Which app this build is, so the deployed-version map can be read for it. */
  private readonly buildEnv = inject(ENV, { optional: true });
  // the build's own id: the iOS portal serves another tenant (appId) from the kring build (spec 1.179)
  private readonly appId = this.buildEnv?.buildId ?? this.buildEnv?.appId ?? '';
  private readonly currentVersion = CURRENT_APP_VERSION;
  private versionConfig: AppVersionConfig | undefined;
  private alertShown = false;
  /** The startup update of a build below minVersion: not tried yet, behind its overlay, or over. */
  private forcedUpdate: 'idle' | 'running' | 'done' = 'idle';
  /** The blocking native update alert while it is up (or being created), so it is never stacked. */
  private nativeAlert: HTMLIonAlertElement | 'creating' | undefined;
  private lastCheckAt = 0;
  /** Live Updates' `ready()` for this start; every bundle change waits for it (the plugin requires that). */
  private liveUpdateReady: Promise<void> = Promise.resolve();
  /** The last i18n skew check, shared by every missing key within I18N_SKEW_CHECK_INTERVAL_MS. */
  private skewCheck: { at: number; result: Promise<boolean> } | undefined;

  private readonly _updateState = signal<AppUpdateState>('idle');
  public readonly updateState = this._updateState.asReadonly();
  /** The version the service worker downloaded (ngsw appData), once `updateState` is `ready`. */
  private readonly _incomingVersion = signal<string | undefined>(undefined);
  public readonly incomingVersion = this._incomingVersion.asReadonly();

  // Release row texts, resolved once here: the menu component exists ~170 times per menu.
  /** The Release row's label while an update is ready to install; '' in every other state. */
  public readonly readyLabel = computed(() => {
    if (this._updateState() !== 'ready') return '';
    const latest = this._incomingVersion();
    return latest
      ? fill(this.updateI18n.menuReady(), { current: this.currentVersion, latest })
      : fill(this.updateI18n.menuReadyNoVersion(), { current: this.currentVersion });
  });
  public readonly downloadingLabel = this.updateI18n.menuDownloading;
  public readonly retryLabel = this.updateI18n.menuRetry;

  getCurrentVersion(): string {
    return this.currentVersion;
  }

  /** The release date of this build as dd.mm.yyyy; '' when package.json carries none. */
  getCurrentReleaseDate(): string {
    return convertDateFormatToString(CURRENT_APP_RELEASE_DATE, DateFormat.IsoDate, DateFormat.ViewDate, false);
  }

  /** The version live for THIS app, falling back to the fleet-wide `latestVersion`. */
  getLatestVersion(): string | undefined {
    const config = this.versionConfig;
    return config?.deployed?.[this.appId] ?? config?.latestVersion;
  }

  /**
   * Wire up update notifications.
   *
   * The authoritative trigger is the service worker's VERSION_READY event: it
   * fires only once a freshly deployed build has actually been downloaded and is
   * ready to activate on THIS device. Prompting off that event (rather than off a
   * version-string mismatch) makes the update reliably applicable — activating it
   * and reloading always lands the user on the new version, so the prompt can
   * never loop. (The old design compared package.json against a Firestore version
   * and called location.reload(); but a plain reload does not activate a waiting
   * SW, so the cached old bundle was re-served and the modal reappeared forever.)
   *
   * The Firestore `app-version` document is kept only as out-of-band policy: it
   * supplies the human-readable version string for the message and the
   * force-update rule (forceUpdate flag, or running version below minVersion).
   */
  checkVersion(): void {
    if (!isBrowser(this.platformId)) return;

    this.liveUpdateReady = this.confirmLiveUpdateBundle();
    this.listenToVersionConfig();
    this.listenForNativeResume();
    this.listenForServiceWorkerUpdates();
    setI18nSkewCheck(() => this.recoverFromI18nSkew());
  }

  /**
   * Called before a missing i18n key is reported. The translation files sit at fixed URLs and
   * Hosting serves only the current deploy, so an old build left open across a release loads
   * the NEW strings — renamed or removed keys then come back missing (SCS-JP/JQ/JR). A version
   * query string cannot help: the old file is gone from the server. So when the live deploy is
   * a different build, move this client onto it instead of reporting the key.
   *
   * @returns true when skew was found and a reload started; false to report the key as usual.
   */
  public recoverFromI18nSkew(): Promise<boolean> {
    const now = Date.now();
    if (this.skewCheck && now - this.skewCheck.at < I18N_SKEW_CHECK_INTERVAL_MS) return this.skewCheck.result;
    const result = this.detectAndRecoverI18nSkew();
    this.skewCheck = { at: now, result };
    return result;
  }

  private async detectAndRecoverI18nSkew(): Promise<boolean> {
    const liveVersion = await this.fetchLiveVersion();
    if (!liveVersion || liveVersion === this.currentVersion) return false;
    // a reload a moment ago did not cure it: the miss is real (or the update failed) — report it
    if (!this.claimReloadSlot()) return false;
    console.warn(`VersionCheckService: i18n files come from ${liveVersion}, this build is ${this.currentVersion}; updating`);
    await this.updateAndReload();
    return true;
  }

  /**
   * The version of the deploy Hosting serves right now, from its ngsw.json (set-env.js stamps
   * `appData.version`). `ngsw-bypass` keeps the service worker out of the way, the timestamp
   * the CDN. Undefined where there is no manifest (dev server, native shell) or when offline.
   */
  private async fetchLiveVersion(): Promise<string | undefined> {
    try {
      const response = await fetch(`/ngsw.json?ngsw-bypass=true&t=${Date.now()}`, { cache: 'no-store' });
      if (!response.ok) return undefined;
      const manifest = await response.json() as { appData?: { version?: unknown } };
      const version = manifest.appData?.version;
      return typeof version === 'string' && version ? version : undefined;
    } catch {
      return undefined; // offline, or the SPA fallback answered with index.html
    }
  }

  /**
   * Download and activate the new version before reloading: a plain reload would let the
   * service worker serve the cached old build again.
   */
  private async updateAndReload(): Promise<void> {
    if (this.swUpdate.isEnabled) {
      try {
        if (await this.swUpdate.checkForUpdate()) await this.swUpdate.activateUpdate();
      } catch (error) {
        console.error('VersionCheckService: failed to update before reloading:', error);
      }
    }
    this.reloadPage();
  }

  /** Keep the latest force-update policy / display version from Firestore. */
  private listenToVersionConfig(): void {
    const configDoc = doc(this.firestore, AppVersionCollection, AppVersionCollection);
    onSnapshot(configDoc, (snapshot) => {
      const config = snapshot.data() as AppVersionConfig | undefined;
      if (config) this.versionConfig = config;
      // forced update first: it marks itself running synchronously, so the store dialog waits for it
      void this.enforceMinVersion();
      void this.checkNativeFloor();
    }, (error) => {
      console.error('VersionCheckService: Firestore listener error:', error);
    });
  }

  /**
   * A build below `minVersion` updates in front of the user instead of in the background: on the web
   * through the service worker, in a native app through Live Updates (spec 1.10 §15.7).
   *
   * The quiet background update leaves a returning user in the old build until the download is
   * done, and that build already renders today's Firestore data (menus, sections) with its old code
   * and labels (KWA-9/A/B). Below the floor that window is not acceptable, so the update runs behind
   * a blocking overlay right away: fetched, activated, reloaded (`upgradeNow`, which also unsticks a
   * worker that reports nothing new). Builds between minVersion and the live one are not touched:
   * they keep the background download and the prompt, so daily releases never make anyone wait.
   *
   * Once per page load, and not right after an automatic reload (loop guard). Gives up after
   * FORCED_UPDATE_TIMEOUT_MS or when this build already is the live one (a floor above the deploy);
   * then the overlay goes and the forced prompt takes over. A download still running at that point
   * may finish later and reload — this build is below the floor, so that is wanted.
   */
  private async enforceMinVersion(): Promise<void> {
    if (this.forcedUpdate !== 'idle') return;
    const channel = forcedUpdateChannel(isNativePlatform(), this.swUpdate.isEnabled, this.liveUpdateAvailable());
    if (!channel) return;
    if (!webUpdateForced(this.versionConfig, this.currentVersion)) return;
    if (!this.claimReloadSlot()) {
      this.forcedUpdate = 'done';
      return;
    }
    this.forcedUpdate = 'running';
    let outcome: { reloading: boolean } | undefined;
    let loading: HTMLIonLoadingElement | undefined;
    try {
      loading = await this.loadingController.create({
        message: fill(this.updateI18n.forcedLoading(), { current: this.currentVersion }),
        backdropDismiss: false,
        keyboardClose: true,
      });
      await loading.present();
      outcome = await Promise.race([
        channel === 'liveUpdate' ? this.upgradeOverTheAir() : this.upgradeNow(),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), FORCED_UPDATE_TIMEOUT_MS)),
      ]);
    } catch (error) {
      console.error('VersionCheckService: the forced update failed:', error);
    }
    // a failed update must not leave the member behind an overlay that never goes
    if (!outcome?.reloading) {
      try {
        await loading?.dismiss();
      } catch {
        // already gone
      }
    }
    if (outcome?.reloading) return;
    this.forcedUpdate = 'done';
    // a download that finished behind the overlay did not prompt: prompt now
    if (this._updateState() === 'ready') void this.promptForUpdate(this._incomingVersion());
    // the native floor waited for the overlay (an update over the air may have lifted it)
    void this.checkNativeFloor();
  }

  /** Native with the Live Update plugin (spec 1.10 §9); false on the web and in older store builds. */
  private liveUpdateAvailable(): boolean {
    return isNativePlatform() && Capacitor.isPluginAvailable('LiveUpdate');
  }

  /**
   * Tell Live Updates that this bundle started (spec 1.10 §9.3). Called once the app has rendered:
   * a bundle that never gets here is rolled back to the previous one after `readyTimeout`.
   */
  private async confirmLiveUpdateBundle(): Promise<void> {
    if (!this.liveUpdateAvailable()) return;
    try {
      const result = await LiveUpdate.ready();
      if (result.rollback) {
        console.warn(`VersionCheckService: bundle ${result.previousBundleId ?? '?'} did not start; back on ${result.currentBundleId ?? 'the built-in bundle'}`);
      }
    } catch (error) {
      console.error('VersionCheckService: Live Updates ready() failed:', error);
    }
  }

  /**
   * The native side of the forced update (spec 1.10 §15.7): fetch the newest bundle of this build's
   * channel now and switch to it. The background strategy may be syncing already when this runs
   * (SYNC_IN_PROGRESS); then wait for it and use what it set. Gives up at the same deadline as the
   * overlay. A newer bundle that is still below the floor reloads once; on that start the channel has
   * nothing newer, so it cannot loop.
   */
  private async upgradeOverTheAir(): Promise<{ reloading: boolean }> {
    await this.liveUpdateReady;
    const deadline = Date.now() + FORCED_UPDATE_TIMEOUT_MS;
    for (;;) {
      try {
        await LiveUpdate.sync();
        break;
      } catch (error) {
        const busy = (error as { code?: string } | undefined)?.code === ErrorCode.SyncInProgress;
        if (!busy || Date.now() >= deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, LIVE_UPDATE_SYNC_RETRY_MS));
      }
    }
    const [next, current] = await Promise.all([LiveUpdate.getNextBundle(), LiveUpdate.getCurrentBundle()]);
    if (!next.bundleId || next.bundleId === current.bundleId) return { reloading: false };
    await LiveUpdate.reload();
    return { reloading: true };
  }

  /** Native only: re-check the floor whenever the app returns, e.g. from the store (spec 1.194 §4). */
  private listenForNativeResume(): void {
    if (!isNativePlatform()) return;
    void App.addListener('resume', () => void this.checkNativeFloor());
  }

  /**
   * Native only (spec 1.194): block a store build below its app's floor in `app-version.native`.
   * The alert cannot be dismissed; its button opens the store and leaves the alert up. It goes away
   * only when the floor no longer applies — removing the floor in Firestore unblocks live, and a
   * newer build passes on its next start.
   *
   * The version compared is `CURRENT_APP_VERSION`, which ships with the web layer: once a bundle
   * arrives over the air it is that bundle's version, so OTA lifts the floor without a store visit
   * (spec 1.194 §6). A native-layer change is never shipped over the air (spec 1.10 §5).
   */
  private async checkNativeFloor(): Promise<void> {
    if (!isNativePlatform()) return;
    // the web layer is being updated over the air behind its overlay; check again when that is over
    if (this.forcedUpdate === 'running') return;
    const platform = Capacitor.getPlatform();
    if (platform !== 'android' && platform !== 'ios') return;
    const policy = nativeUpdateRequired(this.versionConfig, this.appId, platform, this.currentVersion);

    if (!policy) {
      const open = this.nativeAlert;
      this.nativeAlert = undefined;
      if (open && open !== 'creating') await open.dismiss();
      return;
    }
    if (this.nativeAlert) return;
    this.nativeAlert = 'creating';

    const i18n = this.updateI18n;
    const storeUrl = policy.storeUrl;
    const alert = await this.alertController.create({
      header: i18n.nativeHeader(),
      message: fill(storeUrl ? i18n.nativeMessage() : i18n.nativeMessageNoLink(), { current: this.currentVersion }),
      backdropDismiss: false,
      keyboardClose: false,
      buttons: storeUrl ? [{
        text: i18n.nativeButton(),
        // false keeps the alert up: the member comes back from the store to the same block until
        // a newer build is installed.
        handler: () => { this.openStore(storeUrl); return false; },
      }] : [],
    });
    // the floor may have been lifted while the alert was being created
    if (this.nativeAlert !== 'creating') return;
    this.nativeAlert = alert;
    // A lifted floor clears nativeAlert before dismissing. Any other dismissal (an overlay sweep,
    // a navigation) must not unblock the app, so put the alert straight back.
    void alert.onDidDismiss().then(() => {
      if (this.nativeAlert !== alert) return;
      this.nativeAlert = undefined;
      void this.checkNativeFloor();
    });
    await alert.present();
  }

  /** Prompt when the service worker has a new version downloaded and ready. */
  private listenForServiceWorkerUpdates(): void {
    if (!this.swUpdate.isEnabled) return;

    this.swUpdate.versionUpdates.subscribe((evt) => {
      if (evt.type === 'VERSION_DETECTED') {
        this._updateState.set('downloading');
      } else if (evt.type === 'VERSION_READY') {
        // set-env.js stamps the build version into ngsw-config.json's appData, so the incoming
        // manifest names the version we are about to activate — no Firestore round trip needed.
        const version = (evt.latestVersion.appData as { version?: string } | undefined)?.version;
        this._incomingVersion.set(version);
        this._updateState.set('ready');
        void this.promptForUpdate(version);
      } else if (evt.type === 'VERSION_INSTALLATION_FAILED') {
        console.error('VersionCheckService: failed to install the new version:', evt.error);
        this._updateState.set('failed');
      }
    });

    // The SW declares its state unrecoverable when an asset of the running
    // version is neither in its cache nor on the server anymore (typical after a
    // deploy replaced the hashed chunk files while this client kept the old
    // version open). Lazy `@defer`/route chunks then fail to load (NG0750), so
    // the only way forward is a reload, which fetches the current deployment.
    this.swUpdate.unrecoverable.subscribe((event) => {
      this.handleUnrecoverableState(event.reason);
    });

    // Check immediately on startup. On iOS the home-screen PWA is suspended/killed
    // while backgrounded, so the periodic interval below almost never ticks; the
    // launch + foreground checks are what actually surface a new deployment there.
    this.checkForUpdate();

    // Re-check whenever the app returns to the foreground (tab focus / PWA resume).
    // This is the reliable trigger on iOS, where each relaunch fires visibilitychange.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.checkForUpdate();
    });

    // Still poll periodically so long-lived foreground sessions get notified too.
    setInterval(() => this.checkForUpdate(), UPDATE_CHECK_INTERVAL_MS);
  }

  /** Ask the SW to look for a new deployment, throttled to avoid request storms. */
  private checkForUpdate(): void {
    if (!this.swUpdate.isEnabled) return;
    const now = Date.now();
    if (now - this.lastCheckAt < MIN_FOREGROUND_CHECK_INTERVAL_MS) return;
    this.lastCheckAt = now;
    this.swUpdate.checkForUpdate().catch((error) => {
      console.error('VersionCheckService: checkForUpdate failed:', error);
    });
  }

  /**
   * Retry after a failed download (the red icon on the Release row). Not throttled: the user asked.
   * ngsw keeps no record of a version whose installation failed, so a fresh check downloads it again;
   * the outcome arrives as VERSION_READY / VERSION_INSTALLATION_FAILED before the check resolves.
   */
  public async retryUpdate(): Promise<void> {
    if (!this.swUpdate.isEnabled) return;
    this._updateState.set('downloading');
    this.lastCheckAt = Date.now();
    try {
      const found = await this.swUpdate.checkForUpdate();
      // nothing new on the server (e.g. the failed deploy was rolled back): back to the plain row
      if (!found && this._updateState() === 'downloading') this._updateState.set('idle');
    } catch (error) {
      console.error('VersionCheckService: retrying the update failed:', error);
      this._updateState.set('failed');
    }
  }

  /** Install the downloaded version now (the Release row in state `ready`). */
  public async installUpdate(): Promise<void> {
    await this.activateAndReload();
  }

  /**
   * Upgrade on request (the AOC «Update erzwingen» card): ask the service worker for the live
   * deploy now (unthrottled), activate whatever it has, and reload. When the worker reports nothing
   * new although Hosting serves a different build — a worker stuck on an old manifest, as seen on a
   * tablet PWA launched from another app — drop the ngsw registration and its caches so the reload
   * comes from the network. No loop guard: a person asked for it.
   *
   * @returns `reloading: true` when a reload started; otherwise this build is current (or the live
   * version could not be read), with the live version as far as it is known.
   */
  public async upgradeNow(): Promise<{ reloading: boolean; liveVersion?: string }> {
    const liveVersion = await this.fetchLiveVersion();
    if (this.swUpdate.isEnabled) {
      try {
        this.lastCheckAt = Date.now();
        await this.swUpdate.checkForUpdate();
        // activates a version downloaded by this check or by an earlier one the user postponed
        if (await this.swUpdate.activateUpdate()) {
          this.reloadPage();
          return { reloading: true, liveVersion };
        }
      } catch (error) {
        console.error('VersionCheckService: upgradeNow could not update through the service worker:', error);
      }
    }
    if (liveVersion && liveVersion !== this.currentVersion) {
      await this.resetServiceWorker();
      this.reloadPage();
      return { reloading: true, liveVersion };
    }
    return { reloading: false, liveVersion };
  }

  /**
   * Unregister the Angular service worker and delete its caches. Only `ngsw-worker.js`: the FCM
   * worker (`firebase-messaging-sw.js`) keeps push working. The next load registers ngsw again.
   */
  protected async resetServiceWorker(): Promise<void> {
    try {
      if ('serviceWorker' in navigator) {
        const registrations = await navigator.serviceWorker.getRegistrations();
        const ngsw = registrations.filter(r =>
          [r.active, r.waiting, r.installing].some(w => w?.scriptURL.includes('ngsw-worker.js')));
        await Promise.all(ngsw.map(r => r.unregister()));
      }
      if (typeof caches !== 'undefined') {
        const names = await caches.keys();
        await Promise.all(names.filter(n => n.startsWith('ngsw:')).map(n => caches.delete(n)));
      }
    } catch (error) {
      console.error('VersionCheckService: could not reset the service worker:', error);
    }
  }

  /**
   * Recover from an unrecoverable service-worker state by reloading once.
   * A sessionStorage timestamp guards against a reload loop in case the state
   * persists across reloads (e.g. server unreachable).
   */
  private handleUnrecoverableState(reason: string): void {
    console.error(`VersionCheckService: service worker state is unrecoverable (${reason}); reloading to fetch the current version`);
    if (!this.claimReloadSlot()) return;
    this.reloadPage();
  }

  /**
   * Record an automatic reload, unless one happened within the loop-guard interval.
   * A sessionStorage timestamp, so the guard survives the reload it protects.
   */
  private claimReloadSlot(): boolean {
    const lastReloadAt = Number(sessionStorage.getItem(UNRECOVERABLE_RELOAD_KEY) ?? 0);
    if (Date.now() - lastReloadAt < UNRECOVERABLE_RELOAD_MIN_INTERVAL_MS) return false;
    sessionStorage.setItem(UNRECOVERABLE_RELOAD_KEY, String(Date.now()));
    return true;
  }

  /**
   * Open the store listing. A navigation to a host outside the app is handed to the OS by
   * Capacitor, so the Play Store / App Store / TestFlight app opens — not the WebView, and not the
   * in-app browser `Browser.open` would use. A wrapper so tests can intercept it.
   */
  protected openStore(url: string): void {
    window.location.href = url;
  }

  /** Wrapper around location.reload so tests can intercept the reload. */
  protected reloadPage(): void {
    window.location.reload();
  }

  /**
   * @param incomingVersion version the service worker just downloaded, read from the new build's
   * own manifest (ngsw appData). Undefined for builds made before that stamp existed.
   */
  private async promptForUpdate(incomingVersion?: string): Promise<void> {
    if (this.alertShown) return; // a prompt is already open — don't stack alerts
    if (this.forcedUpdate === 'running') return; // the forced update is already installing it
    this.alertShown = true;

    const config = this.versionConfig;
    // Prefer the incoming build's own version. The Firestore fallback lags — `deployed.<appId>`
    // is set by hand after the hosting deploy — so it can still name the version we already run;
    // then quote nothing ("new version 7.13.2 available, you run 7.13.2") and use the plain message.
    const configured = incomingVersion ?? this.getLatestVersion();
    const latestVersion = configured && compareAppVersions(configured, this.currentVersion) > 0
      ? configured : undefined;
    const forceUpdate = config?.forceUpdate === true ||
      (config?.minVersion !== undefined && compareAppVersions(this.currentVersion, config.minVersion) < 0);

    const i18n = this.updateI18n;
    const message = latestVersion
      ? fill(i18n.messageWithVersion(), { latest: latestVersion, current: this.currentVersion })
      : fill(i18n.message(), { current: this.currentVersion });
    const alert = await this.alertController.create({
      header: i18n.header(),
      message,
      backdropDismiss: !forceUpdate,
      buttons: forceUpdate ? [
        {
          text: i18n.now(),
          role: 'confirm'
        }
      ] : [
        {
          text: i18n.later(),
          role: 'cancel'
        },
        {
          text: i18n.now(),
          role: 'confirm'
        }
      ]
    });

    await alert.present();
    const { role } = await alert.onWillDismiss();
    this.alertShown = false; // allow a future (newer) VERSION_READY to prompt again
    if (role === 'confirm') {
      await this.activateAndReload();
    }
  }

  /**
   * Activate the version the service worker already downloaded, then reload so the
   * page is served by the new version. activateUpdate() is the step a plain
   * location.reload() omits — without it the old cached bundle keeps being served.
   */
  private async activateAndReload(): Promise<void> {
    try {
      if (this.swUpdate.isEnabled) {
        await this.swUpdate.activateUpdate();
      }
    } catch (error) {
      console.error('VersionCheckService: failed to activate the new version:', error);
    }
    this.reloadPage();
  }
}
