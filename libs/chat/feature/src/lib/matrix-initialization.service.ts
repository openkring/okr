import { ApplicationRef, computed, createComponent, effect, EnvironmentInjector, inject, Injectable, Injector, runInInjectionContext, Signal, untracked } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import { Badge } from '@capawesome/capacitor-badge';
import { addBreadcrumb, captureMessage } from '@sentry/angular';
import { BehaviorSubject, combineLatest, debounceTime, map, of, switchMap, tap } from 'rxjs';

import { AppStore } from '@okr/shared-feature';
import { MatrixChatService } from '@okr/chat-data-access';
import { ChatStatusService, FcmService, FirestoreService, PortalDeviceService, retryServerBadgeLedger, writeBadgeLedgerFromPage, writeServerBadgeLedger } from '@okr/shared-data-access';
import { ENV, isValidTenantId } from '@okr/shared-config';
import { BADGE_COUNTS_DOC_ID, BadgeCollection, ChatBlockedError, UserCollection } from '@okr/shared-models';
import { allPartsReady, deliveredOfTenant, portalIconBadge, pushTapTarget, BadgeParts, BadgePartsReady, chatBlockedAlertMessage, correctionAllowed, countedDeliveredNotifications, getDisplayMode, isInstalledDisplayMode, LEDGER_CORRECTION_WINDOW_MS, ledgerPartsToWrite, nextCorrectionAt, ServerBadgeLedger, isKioskOnly, isRegistrationStale, PUSH_PROMPT_SNOOZE_MS, PushPermissionState, readyBadgeParts, shouldAskForPush, shouldShowPushSettingsHint, shouldSnoozePushPrompt } from '@okr/shared-util-core';
import { I18nService } from '@okr/shared-i18n';
import { CHAT_BLOCKED_ALERT_I18N_KEYS, CHAT_FEATURE_ID, ChatBlockedAlertI18n, ChatGate, chatBadgePartReady, chatGateOf, isChatUnavailable, PUSH_BLOCKED_HINT_I18N_KEYS, PUSH_PROMPT_I18N_KEYS } from '@okr/chat-util';
import { FeatureStore } from '@okr/tenant-feature';
import { isAndroid, isIOS, isMacOS } from '@okr/shared-util-angular';
import { AlertController } from '@ionic/angular';

import { KioskCallWindow } from './kiosk-call-window';
import { MatrixChatStore } from './matrix-chat.store';

/** Quiet time before the open app writes its badge parts to the server ledger (1.127 N1). */
const SERVER_BADGE_LEDGER_DEBOUNCE_MS = 2000;

/** Delay after a foreground native push before the app re-applies its own badge total. */
const NATIVE_BADGE_REAPPLY_DELAY_MS = 1000;

/** Same parts, including which ones are present (undefined = not loaded, never written). */
function sameBadgeParts(a: Partial<BadgeParts>, b: Partial<BadgeParts>): boolean {
  return a.chat === b.chat && a.tasks === b.tasks && a.invitations === b.invitations;
}

/**
 * Service to initialize Matrix chat early in the app lifecycle.
 * This runs after user authentication and prepares Matrix before the user navigates to chat.
 *
 * Push (FCM token, listeners) and the icon badge do NOT wait for Matrix (1.127): they start at
 * bootstrap, so a blocked or failing chat still leaves task, invitation and calendar pushes
 * working. Only the Matrix pusher (chat pushes) follows once Matrix is in use.
 */
@Injectable({
  providedIn: 'root'
})
export class MatrixInitializationService {
  private readonly appStore = inject(AppStore);
  private readonly matrixService = inject(MatrixChatService);
  private readonly matrixChatStore = inject(MatrixChatStore);
  private readonly fcmService = inject(FcmService);
  private readonly portalDevice = inject(PortalDeviceService);
  private readonly env = inject(ENV);
  private readonly firestoreService = inject(FirestoreService);
  private readonly alertController = inject(AlertController);
  private readonly i18nService = inject(I18nService);
  private readonly blockedAlertI18n = inject(I18nService).translateAll(CHAT_BLOCKED_ALERT_I18N_KEYS) as ChatBlockedAlertI18n;
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  private readonly environmentInjector = inject(EnvironmentInjector);
  private readonly appRef = inject(ApplicationRef);
  private readonly chatStatus = inject(ChatStatusService);
  private readonly featureStore = inject(FeatureStore);
  private initializationStarted = false;
  private kioskCallWindowMounted = false;
  /** The uid this device last registered for push; undefined while signed out. */
  private pushUid: string | undefined;
  /** When pushUid last registered successfully (epoch ms); in memory only, see refreshPushIfStale. */
  private pushRegisteredAt: number | undefined;
  /** registerPush calls still running (exact per call); the visibility refresh waits for 0. */
  private pushRegistrationsRunning = 0;

  /**
   * Gate state (ChatGate): 'none' (signed out), 'pending' (feature set not loaded yet), 'off'
   * (the tenant switched the chat feature off), 'blocked' (1.107, chat blocked for this person)
   * or 'open'. A string so the effect below re-runs only on a real flip, not on every user-doc
   * update.
   */
  private readonly chatGate = computed<ChatGate>(() => {
    const user = this.appStore.currentUser();
    const featuresSettled = this.featureStore.settled();
    return chatGateOf({
      signedIn: !!user,
      featuresSettled,
      chatEnabled: featuresSettled && this.featureStore.isEnabled()(CHAT_FEATURE_ID),
      blocked: !!user && this.chatStatus.isEffectivelyBlocked(user.personKey),
    });
  });

  /**
   * Start watching for user authentication and initialize Matrix when ready.
   * This is called once during app bootstrap.
   */
  startEarlyInitialization(): void {
    if (this.initializationStarted) {
      return;
    }
    
    this.initializationStarted = true;
    console.log('MatrixInitializationService: Starting early initialization watcher');

    // Independent of Matrix: the tasks and invitations parts must reach the icon badge even when
    // the chat never connects (blocked, credentials or sync failing) or push registration hangs.
    this.startBadgeSync();

    // Independent of Matrix as well (1.127): push listeners and token registration.
    this.startPushSession();

    // Live transitions (1.107): connect while chat is open for the signed-in user, disconnect
    // (keeping the cache) when an admin blocks it. runInInjectionContext is needed because this
    // is called from APP_BOOTSTRAP_LISTENER. Only chatGate is tracked; the async work is untracked.
    runInInjectionContext(this.injector, () => effect(() => {
      const gate = this.chatGate();
      untracked(() => {
        if (gate === 'open') {
          void this.initializeMatrix();
        } else if ((gate === 'blocked' || gate === 'off') && this.matrixService.isInitialized) {
          console.log(`MatrixInitializationService: chat ${gate}, disconnecting Matrix`);
          // disconnect() hangs up a running call; tell the user why it ended (block only: a
          // tenant that switched chat off has no call to end in its app).
          const hadCall = this.matrixService.hasActiveCall();
          void this.matrixService.disconnect();
          if (hadCall && gate === 'blocked') void this.showCallEndedByBlockAlert();
        }
        // 'none' (logout): MatrixChatService disconnects and wipes the cache on its own.
        // 'pending': wait for the tenant's feature set before starting anything.
      });
    }));
  }

  /**
   * After login: if push is undecided on this device (native app or installed PWA), ask in-app
   * before the system prompt — iOS shows that one only once. «Erlauben» is the user gesture the
   * system prompt needs, so its handler starts the registration synchronously — the
   * permission request must run inside the tap, not after the alert's dismiss animation.
   * «Später», a backdrop tap, and an «Erlauben» that did not end in `granted` snooze for
   * PUSH_PROMPT_SNOOZE_MS on this device (shouldSnoozePushPrompt).
   */
  private async askForPushIfUndecided(uid: string): Promise<void> {
    const snoozeKey = 'okr.pushPrompt.snoozedUntil';
    let snoozedUntil: number | undefined;
    try { snoozedUntil = Number(localStorage.getItem(snoozeKey)) || undefined; } catch { /* storage blocked: ask again */ }
    // Any installed mode counts, not only `standalone` (spec 1.99 A5).
    const isStandalone = typeof window !== 'undefined' && isInstalledDisplayMode(getDisplayMode(
      window.matchMedia ? q => window.matchMedia(q).matches : undefined,
      (navigator as { standalone?: boolean }).standalone,
    ));
    const state = await this.fcmService.getPermissionState();
    if (!shouldAskForPush({ state, isNative: Capacitor.isNativePlatform(), isStandalone, snoozedUntil, now: Date.now() })) return;

    // Resolved here, not via translateAll: this runs right after login, before the chat scope has
    // loaded, and a translateAll signal still reads '' then — the native app showed an empty alert.
    const [header, message, later, allow] = await Promise.all([
      PUSH_PROMPT_I18N_KEYS.header, PUSH_PROMPT_I18N_KEYS.message, PUSH_PROMPT_I18N_KEYS.later, PUSH_PROMPT_I18N_KEYS.allow,
    ].map(key => this.i18nService.translateOnce(key)));
    if (!header || !allow) return; // scope failed to load: ask on the next login instead
    let registration: Promise<string | null> | undefined;
    let allowTappedAt = 0;
    const alert = await this.alertController.create({
      header,
      message,
      buttons: [
        { text: later, role: 'cancel' },
        {
          text: allow,
          role: 'confirm',
          // Not awaited: enablePush runs synchronously up to Notification.requestPermission(),
          // so the prompt is reached inside the click (1.127).
          handler: () => {
            allowTappedAt = Date.now();
            registration = this.registerPush(uid, true).catch(err => {
              console.warn('MatrixInitializationService: push registration after prompt failed:', err);
              return null;
            });
          },
        },
      ],
    });
    await alert.present();
    const { role } = await alert.onWillDismiss();
    const answeredAllow = role === 'confirm';
    const token = registration ? await registration : null;
    const system: PushPermissionState | 'not-asked' = answeredAllow
      ? await this.fcmService.getPermissionState().catch((): PushPermissionState => 'prompt')
      : 'not-asked';
    if (shouldSnoozePushPrompt(answeredAllow, system === 'not-asked' ? 'prompt' : system)) {
      try { localStorage.setItem(snoozeKey, String(Date.now() + PUSH_PROMPT_SNOOZE_MS)); } catch { /* best effort */ }
    }
    this.reportPushPromptOutcome(role, isStandalone, system, token, answeredAllow && allowTappedAt ? Date.now() - allowTappedAt : undefined);
    if (shouldShowPushSettingsHint(answeredAllow, system === 'not-asked' ? 'prompt' : system)) {
      await this.showPushSettingsHint();
    }
  }

  /**
   * After a refused «Erlauben»: say where push can still be turned on. iOS may refuse without
   * showing its dialog when notifications for the app are off in the iPhone settings (SCS-JJ) —
   * neither this prompt nor the profile button gets past that, only the device settings do. The
   * same on a Mac: a web app in the Dock is refused by macOS when its notifications are off in the
   * System Settings (SC7-5), so the browser-settings text would point to the wrong place.
   */
  private async showPushSettingsHint(): Promise<void> {
    try {
      // Mac first: the iOS app on an Apple Silicon Mac reports the platform `ios`
      const platform = isMacOS() ? 'mac'
        : Capacitor.isNativePlatform() ? Capacitor.getPlatform()
        : isIOS() ? 'ios' : isAndroid() ? 'android' : 'other';
      const messageKey = platform === 'ios' ? PUSH_BLOCKED_HINT_I18N_KEYS.ios
        : platform === 'android' ? PUSH_BLOCKED_HINT_I18N_KEYS.android
        : platform === 'mac' ? PUSH_BLOCKED_HINT_I18N_KEYS.mac
        : PUSH_BLOCKED_HINT_I18N_KEYS.other;
      const [header, message, ok] = await Promise.all(
        [PUSH_BLOCKED_HINT_I18N_KEYS.header, messageKey, PUSH_BLOCKED_HINT_I18N_KEYS.ok].map(key => this.i18nService.translateOnce(key)),
      );
      if (!header || !message) return;
      const alert = await this.alertController.create({ header, message, buttons: [{ text: ok || 'OK', role: 'cancel' }] });
      await alert.present();
    } catch { /* a hint only */ }
  }

  /**
   * Records each push decision on a device, so «did the dialog appear, and what was answered?» can
   * be answered afterwards (iOS shows its system dialog only once). Carries the in-app answer and,
   * after «Erlauben», the system result: `granted`, `denied`, or still `prompt` (the system dialog
   * did not appear or was dismissed). `systemMs` is the time from the tap to the result — a denial
   * within a few hundred ms means no dialog was shown.
   *
   * Only an «Erlauben» that did not end in a saved token becomes a Sentry issue. The other
   * outcomes (success, «Später», backdrop) are a breadcrumb: as issues they opened one ticket per
   * tenant project on its first prompt (KRING-1, BKG-4, SC7-1, LA21STAEFA-4) without anything to
   * fix. `granted` without a token usually means the native token came after
   * NATIVE_REGISTRATION_TIMEOUT_MS; the refresh listener then still saves it.
   */
  private reportPushPromptOutcome(
    role: string | undefined,
    isStandalone: boolean,
    system: PushPermissionState | 'not-asked',
    token: string | null,
    systemMs: number | undefined,
  ): void {
    try {
      const answer = role === 'confirm' ? 'allow' : role === 'cancel' ? 'later' : (role ?? 'none');
      const platform = Capacitor.isNativePlatform() ? Capacitor.getPlatform() : isStandalone ? 'pwa' : 'web';
      const message = `Push prompt: ${answer} → ${system}`;
      const tags = { pushPromptAnswer: answer, pushPromptSystem: system, pushPromptPlatform: platform, pushPromptToken: token ? 'saved' : 'none' };
      if (answer !== 'allow' || (system === 'granted' && token)) {
        addBreadcrumb({ category: 'push', level: 'info', message, data: { ...tags, systemMs } });
        return;
      }
      captureMessage(message, { level: 'warning', tags, extra: { systemMs } });
    } catch { /* telemetry only */ }
  }

  /**
   * Register this device's push token for uid. The Matrix pusher follows only once Matrix is up
   * and chat is open: chatGate() reads 'open' while the block status is still loading, and the
   * Synapse account may not exist yet on a first login. If Matrix comes up later,
   * initializeMatrix adds the pusher (ensureMatrixPusher); this covers the other ordering.
   */
  private async registerPush(uid: string, allowPrompt: boolean): Promise<string | null> {
    // No await before enablePush: on the prompt path it must reach requestPermission() in the tap.
    this.pushRegistrationsRunning++;
    try {
      const token = await this.fcmService.enablePush(uid, allowPrompt, false);
      if (token && this.matrixService.isInitialized && this.chatGate() === 'open') await this.fcmService.ensureMatrixPusher();
      if (token && uid === this.pushUid) this.pushRegisteredAt = Date.now();
      // iOS portal: the same token on every other signed-in tenant account, and their counts.
      if (token) void this.portalDevice.registerToken(token, Capacitor.getPlatform() === 'ios' ? 'ios' : Capacitor.isNativePlatform() ? 'android' : 'web');
      else void this.portalDevice.refresh();
      return token;
    } finally {
      this.pushRegistrationsRunning--;
    }
  }

  /**
   * Silent daily refresh for long-lived sessions (1.127): the token doc's updatedAt moves only on
   * a registration (app start), and the morning job prunes tokens unused for 60 days together
   * with their Matrix pushers — so an always-open desktop PWA or a native app that only ever
   * resumes would lose push while still running. (The kiosk iPad stays fresh anyway: Kiosker
   * reloads the page on its native timer, «Zeit zwischen Neuladen», which is a cold start.) Runs when the app becomes visible again (Capacitor fires
   * visibilitychange on native resume too), only with permission already granted, and never
   * prompts.
   */
  private async refreshPushIfStale(): Promise<void> {
    const uid = this.pushUid;
    if (!uid || this.pushRegistrationsRunning > 0 || !isRegistrationStale(this.pushRegisteredAt, Date.now())) return;
    if (await this.fcmService.getPermissionState() !== 'granted') return;
    if (uid !== this.pushUid || this.pushRegistrationsRunning > 0) return; // signed out or started meanwhile
    await this.registerPush(uid, false);
  }

  /**
   * Keep the app-icon badge and the server badge ledger in sync with the total notification
   * count while the app is open (the service worker / the push gateway handle the closed app).
   *
   * The total is chat unread + open assigned tasks + unanswered invitations, each 0 while the member
   * has that source switched off in-app (1.241 §9; support and Notfall rooms always count), matching the main-menu
   * badge (MenuStore.notificationCount) exactly. setAppBadge / Badge.set write an ABSOLUTE value, so
   * a writer that knows only its own part silently destroys the others: this used to publish the
   * chat count alone, which meant opening the PWA cleared a task-driven badge while the tasks were
   * still open.
   *
   * Started from startEarlyInitialization, not after the Matrix client is up: it used to sit behind
   * ensureInitialized and push registration, so a chat that never connected left a stale
   * background badge on the icon forever.
   *
   * Three writers (spec 1.127 N1):
   * - Web / PWA: setAppBadge plus the device ledger for the push service worker (1.93), as before.
   *   The chat part is 0 until the rooms have synced (and while chat is blocked); the
   *   subscription corrects the badge once the count settles. Reconciled on visibilitychange.
   * - Native (iOS / Android): Badge.set / Badge.clear (@capawesome/capacitor-badge), and at 0 the
   *   delivered notifications are removed. Only for a signed-in member and only once EVERY part
   *   has loaded (allPartsReady): a 0 that only means «not loaded yet» must not clear the badge or
   *   the tray. At 0 only the counted banners (chat, tasks, invitations) leave the tray.
   *   Reconciled on every appStateChange and after a foreground push. The iOS badge permission
   *   comes with the push permission, so Badge.requestPermissions is never called.
   * - Server ledger `users/{uid}/badge/counts` (web and native): only the parts that have loaded
   *   (readyBadgeParts), debounced, written whenever the server doc differs from them. A lower
   *   sum makes the server send a badge-only push to the member's other iOS devices, so a part
   *   that has not loaded is never written.
   */
  private startBadgeSync(): void {
    const isNative = Capacitor.isNativePlatform();

    // Only the badge follows the member's switch (1.241 §9): Matrix stays connected, so the chat page
    // keeps its unread marks, support and Notfall rooms still count, and the real count is back at
    // once when chat is switched on again.
    const badgeParts = computed<BadgeParts>(() => ({
      chat: this.chatGate() === 'open' ? this.matrixChatStore.badgeUnreadCount() : 0,
      tasks: this.appStore.openTaskCount(),
      invitations: this.appStore.openInvitationCount(),
    }), { equal: sameBadgeParts });
    const badgeTotal = computed(() => {
      const parts = badgeParts();
      return parts.chat + parts.tasks + parts.invitations;
    });
    // Which parts are the real count. Chat: off for the tenant, blocked (or signed out) is a
    // true 0; pending is not known yet; an open chat only after a live /sync — PREPARED also fires
    // for the IndexedDB cache replay, whose unread counts predate what was read on another device
    // meanwhile (see closeReadNotifications).
    const partsReady = computed<BadgePartsReady>(() => ({
      chat: chatBadgePartReady(this.chatGate(), this.matrixChatStore.syncState()),
      tasks: this.appStore.openTaskCountLoaded(),
      invitations: this.appStore.openInvitationCountLoaded(),
    }), { equal: (a, b) => a.chat === b.chat && a.tasks === b.tasks && a.invitations === b.invitations });
    const uid = computed(() => this.appStore.currentUser()?.okey);

    this.startServerBadgeLedger(uid, badgeParts, partsReady);

    if (isNative) {
      this.startNativeBadge(uid, badgeTotal, partsReady);
      return;
    }
    if (!('setAppBadge' in navigator)) return;
    const applyBadge = (count: number) => {
      const nav = navigator as Navigator & {
        setAppBadge?: (n: number) => Promise<void>;
        clearAppBadge?: () => Promise<void>;
      };
      if (count > 0) {
        nav.setAppBadge?.(count).catch(() => { /* no-op: badge API failure is non-critical */ });
      } else {
        nav.clearAppBadge?.().catch(() => { /* no-op: badge API failure is non-critical */ });
      }
    };

    runInInjectionContext(this.injector, () =>
      toObservable(badgeTotal).subscribe(applyBadge)
    );
    // Hand the parts to the push service worker's badge ledger (spec 1.93): a push only knows its
    // own part, so the worker needs the other two to write the right total while the app is closed.
    runInInjectionContext(this.injector, () =>
      toObservable(badgeParts).subscribe(parts => void writeBadgeLedgerFromPage(parts))
    );

    // Reconcile the badge whenever the PWA becomes visible again. A background push (or a message
    // read on another device) can leave the OS icon badge out of sync with the real count while the
    // app is closed. Forcing it back to the true total on resume fixes that.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        applyBadge(badgeTotal());
      }
    });
  }

  /**
   * The app's writes to the server badge ledger (1.127 N1). While signed in, the app listens to
   * `users/{uid}/badge/counts` and, 2 s after the last change, writes its ready parts whenever the
   * server's value of any of them differs (ledgerPartsToWrite). Compared against the server doc,
   * not the last write: the push gateway adds +1 per chat message even while the member reads it
   * here, and only this correction removes those phantom unread. The write's own snapshot then
   * equals the app's parts, so it does not loop.
   * A logout inside the debounce replaces the pending value with «nobody», and the subscriber
   * drops a write whose uid is no longer the signed-in one, so nothing is written for the old uid.
   * Damping (final review I1, re-review): two open devices whose ready parts differ would
   * overwrite each other forever. A write while no local ready part changed since this app's last
   * write is a correction; at most 3 corrections in any 60 s (correctionAllowed, a pure rolling
   * window). A damped correction is retried once the oldest one leaves the window
   * (nextCorrectionAt), so the gateway's phantom chat count is still corrected on an always-open
   * app. The history is per session and uid.
   * A write the server refused (permission-denied) is not repeated until the app comes back to the
   * front (retryServerBadgeLedger); only then the comparison runs again.
   */
  private startServerBadgeLedger(uid: Signal<string | undefined>, badgeParts: Signal<BadgeParts>, partsReady: Signal<BadgePartsReady>): void {
    const readyParts = computed(() => readyBadgeParts(badgeParts(), partsReady()), { equal: sameBadgeParts });
    let localChangedAt = Date.now();
    let lastWriteAt: number | undefined;
    let corrections: number[] = [];
    let historyUid: string | undefined;
    // Re-runs the comparison when a damped correction may be retried.
    const retry$ = new BehaviorSubject<number>(0);
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && retryServerBadgeLedger()) retry$.next(Date.now());
    });
    runInInjectionContext(this.injector, () => {
      const serverLedger$ = toObservable(uid).pipe(
        switchMap(current => current
          ? this.firestoreService.readObject<Partial<ServerBadgeLedger>>(`${UserCollection}/${current}/${BadgeCollection}`, BADGE_COUNTS_DOC_ID)
              .pipe(map(server => ({ uid: current, server })))
          : of(undefined)),
      );
      const readyParts$ = toObservable(readyParts).pipe(tap(() => { localChangedAt = Date.now(); }));
      combineLatest([serverLedger$, readyParts$, retry$]).pipe(
        map(([ledger, ready]) => ledger ? { uid: ledger.uid, parts: ledgerPartsToWrite(ledger.server, ready) } : undefined),
        debounceTime(SERVER_BADGE_LEDGER_DEBOUNCE_MS),
      ).subscribe(w => {
        if (!w?.parts) return; // signed out, or the server already holds the app's parts
        if (w.uid !== untracked(uid)) return; // signed out or switched while debouncing
        if (w.uid !== historyUid) {
          historyUid = w.uid;
          corrections = [];
          lastWriteAt = undefined;
        }
        const now = Date.now();
        const isCorrection = lastWriteAt !== undefined && lastWriteAt > localChangedAt;
        if (isCorrection) {
          if (!correctionAllowed(corrections, now)) {
            // damped (another device disagrees, or a burst of chat): retry when the window frees
            const at = nextCorrectionAt(corrections, now);
            if (at !== undefined && retryTimer === undefined) {
              retryTimer = setTimeout(() => { retryTimer = undefined; retry$.next(Date.now()); }, at - now);
            }
            return;
          }
          corrections = [...corrections.filter(t => t > now - LEDGER_CORRECTION_WINDOW_MS), now];
        }
        lastWriteAt = now;
        void writeServerBadgeLedger(w.uid, w.parts);
      });
    });
  }

  /**
   * Native app-icon badge (1.127 N1): the absolute total, written only for a signed-in member once
   * every part has loaded. At 0 the delivered notifications the badge counts go too (chat, tasks,
   * invitations — countedDeliveredNotifications); other banners stay in the tray.
   * Re-applied on every app state change and after a push arrives in the foreground: the OS sets
   * the push's aps.badge (the server's sum) on presentation, which may differ from the app's.
   * Best effort: a plugin failure is logged, never thrown.
   */
  private startNativeBadge(uid: Signal<string | undefined>, badgeTotal: Signal<number>, partsReady: Signal<BadgePartsReady>): void {
    const ownTotal = computed(() => uid() && allPartsReady(partsReady()) ? badgeTotal() : undefined);
    // iOS portal (design 2026-12-13 §5): the icon shows the sum over all saved tenants — this one's
    // live total plus the others' counts from the last device sync.
    const portal = this.portalDevice.isPortal;
    if (portal) {
      runInInjectionContext(this.injector, () => toObservable(ownTotal).subscribe(total => this.portalDevice.own.set(total)));
    }
    const knownTotal = portal ? this.portalDevice.iconBadge : ownTotal;
    // Signed out (final review, deferred item 5): clear the badge the last member left. Without
    // this a badge re-set after the logout clear (a late write, a push) stays on the icon. Only on
    // the step from a uid to none: at cold start the uid is undefined until the user loads, and
    // clearing then would drop the badge a background push just set.
    let signedInUid: string | undefined;
    runInInjectionContext(this.injector, () =>
      toObservable(uid).subscribe(current => {
        if (signedInUid !== undefined && current === undefined) {
          // Portal: the other tenants are still signed in, their counts stay (FcmService.disablePush).
          const rest = portal ? portalIconBadge(0, this.portalDevice.others(), this.env.tenantId) : undefined;
          (rest ? Badge.set({ count: rest }) : Badge.clear())
            .catch(err => console.warn('MatrixInitializationService: resetting the badge failed:', err));
        }
        signedInUid = current;
      })
    );
    const applyNativeBadge = (count: number | undefined) => {
      if (count === undefined) return;
      if (count > 0) {
        Badge.set({ count }).catch(err => console.warn('MatrixInitializationService: Badge.set failed:', err));
      } else {
        Badge.clear().catch(err => console.warn('MatrixInitializationService: Badge.clear failed:', err));
      }
      // At an own total of 0 the counted banners go — in the portal only this tenant's.
      if (untracked(ownTotal) === 0) void this.removeCountedDeliveredNotifications(portal ? this.env.tenantId : undefined);
    };
    const reapply = () => applyNativeBadge(untracked(knownTotal));
    runInInjectionContext(this.injector, () =>
      toObservable(knownTotal).subscribe(applyNativeBadge)
    );
    // Every state change (not only resume): a push received in the background set the badge from
    // the server's view.
    void App.addListener('appStateChange', ({ isActive }) => {
      reapply();
      if (portal && isActive) void this.portalDevice.refresh();
    });
    // A foreground push: its badge is applied when iOS presents it, so correct it just after.
    void PushNotifications.addListener('pushNotificationReceived', () => {
      setTimeout(reapply, NATIVE_BADGE_REAPPLY_DELAY_MS);
    });
  }

  /**
   * Remove the delivered chat / task / invitation notifications (badge total 0); best effort.
   * With `tenantId` (portal) only that tenant's.
   */
  private async removeCountedDeliveredNotifications(tenantId?: string): Promise<void> {
    try {
      const { notifications } = await PushNotifications.getDeliveredNotifications();
      const all = countedDeliveredNotifications(notifications);
      const counted = tenantId ? deliveredOfTenant(all, tenantId) : all;
      if (counted.length > 0) await PushNotifications.removeDeliveredNotifications({ notifications: counted });
    } catch (err) {
      console.warn('MatrixInitializationService: removing delivered notifications failed:', err);
    }
  }

  /**
   * Push listeners and token registration, started at bootstrap and independent of Matrix
   * (1.127): they used to run behind ensureInitialized, so a blocked chat or a failing Matrix
   * login meant no push at all on this device. Listeners attach once, synchronously.
   */
  private startPushSession(): void {
    if (Capacitor.isNativePlatform()) {
      // Native iOS/Android: PushNotifications fires when app is open (foreground).
      // The OS presents the banner in the foreground too (presentationOptions), but an incoming
      // call must not wait for a tap: navigate to it directly.
      PushNotifications.addListener('pushNotificationReceived', notification => {
        const data = notification.data as Record<string, string> | undefined;
        if (data?.['type'] !== 'video-call') return;
        // A Jitsi ring (spec 1.187) carries its callId: the app's ringing screen shows it — not this handler's business.
        if (data['callId']) return;
        if (this.isChatBlockedForMe()) return; // 1.107: no call to land on while blocked
        // Portal: a call for another tenant waits for a tap (that switches tenant); no auto-jump.
        if (this.portalDevice.isPortal && data['tenantId'] && data['tenantId'] !== this.env.tenantId) return;
        const url = data['url'];
        if (url) {
          this.router.navigateByUrl(url);
        }
      });

      // Native: tapping a notification when app was backgrounded/closed
      PushNotifications.addListener('pushNotificationActionPerformed', action => {
        // Portal: a push of another tenant reloads into that tenant (`?tenant=`, design §7).
        const target = pushTapTarget(action.notification.data as Record<string, unknown> | undefined,
          this.env.tenantId, this.portalDevice.isPortal, isValidTenantId);
        if (target.kind === 'switch') window.location.replace(target.url);
        else if (target.kind === 'navigate') this.router.navigateByUrl(target.url);
      });
    } else {
      // Web / PWA: foreground FCM messages. The banner for a push that arrives while a window is
      // visible is shown by the FCM worker's own `push` listener (firebase-messaging-sw.js,
      // 1.127 R3) — it must be shown inside the push event, or iOS counts the push as silent
      // and revokes the subscription. The page only routes a video call to its room.
      this.fcmService.listenForMessages().subscribe(payload => {
        if (payload?.data?.['type'] !== 'video-call') return;
        // A Jitsi ring (spec 1.187) carries its callId: the app's ringing screen shows it — not this handler's business.
        if (payload.data['callId']) return;
        if (this.isChatBlockedForMe()) return; // 1.107: no navigation to a call while blocked
        const url = payload.data['url'] as string | undefined;

        // Navigate directly to the chat page so the user lands on the call
        if (url) {
          this.router.navigateByUrl(url);
        }
      });

      // A tapped notification whose worker could not route the open window itself
      // (see focusOrOpen in firebase-messaging-sw.js).
      this.fcmService.notificationClicks().subscribe(url => this.router.navigateByUrl(url));

      // Close chat banners for rooms that are no longer unread. Nothing else ever closes a
      // displayed notification (only notificationclick does), so a DM the user already read
      // or answered — here or on another device — kept sitting in the OS notification centre.
      // Synapse's clearing push is dropped server-side (matrixPushGateway), so this is the
      // only signal. Video-call banners are left alone: they ring with requireInteraction.
      const closeReadNotifications = async () => {
        // Subscribed at bootstrap, before Matrix has synced: unreadRooms() is [] until then, so
        // without this guard every chat banner would be closed as "read". isInitialized alone is
        // not enough — it is true right after startClient — and neither is PREPARED: with the
        // IndexedDB cache PREPARED fires first for the cache replay, whose unread counts predate
        // the banners that arrived while the app was closed. Only SYNCING (a live /sync after
        // PREPARED) reflects what was read here or on another device.
        if (!this.matrixService.isInitialized) return;
        if (this.matrixChatStore.syncState() !== 'SYNCING') return;
        if (!('serviceWorker' in navigator)) return;
        // The FCM worker's registration: the banners are its own, ngsw's lists none of them.
        const reg = await this.fcmService.getPushRegistration().catch(() => undefined);
        // Safari on macOS only exposes getNotifications() in an installed PWA (SCS-4N).
        if (!reg || typeof reg.getNotifications !== 'function') return;
        const unread = new Set(this.matrixChatStore.unreadRooms().map(r => r.roomId));
        for (const n of await reg.getNotifications()) {
          const data = n.data as { type?: string; roomId?: string } | undefined;
          if (data?.type === 'chat' && data.roomId && !unread.has(data.roomId)) n.close();
        }
      };
      // Re-run on unread changes AND when the live sync arrives: the unread list may already be
      // settled from the cache replay, so the transition to SYNCING alone must trigger a pass.
      const unreadAfterLiveSync = computed(() => ({
        live: this.matrixChatStore.syncState() === 'SYNCING',
        unread: this.matrixChatStore.unreadRooms(),
      }), { equal: (x, y) => x.live === y.live && x.unread === y.unread });
      runInInjectionContext(this.injector, () =>
        toObservable(unreadAfterLiveSync).subscribe(() => closeReadNotifications())
      );
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') closeReadNotifications();
      });
    }

    // Register for push per signed-in user (FCM token; the Matrix pusher only once Matrix is up,
    // see registerPush). Without a decided permission nothing registers here — iOS and Android 13+
    // need a user gesture — so ask once, in-app first (spec 1.10 Phase 3 follow-up). A logout
    // resets the uid (AuthService.logout removes the token), so the next user registers anew.
    const uid = computed(() => this.appStore.currentUser()?.okey);
    runInInjectionContext(this.injector, () => effect(() => {
      const current = uid();
      untracked(() => {
        if (!current) {
          this.pushUid = undefined;
          this.pushRegisteredAt = undefined;
          return;
        }
        if (current === this.pushUid || !this.fcmService.isSupported()) return;
        this.pushUid = current;
        // A new signed-in uid: the one point that lifts the logout latch (FcmService.disablePush).
        this.fcmService.beginSession();
        void this.registerPush(current, false)
          .catch(err => {
            console.warn('MatrixInitializationService: push registration failed (non-critical):', err);
            return null;
          })
          .then(token => token ? undefined : this.askForPushIfUndecided(current))
          .catch(err => console.warn('MatrixInitializationService: push prompt failed:', err));
      });
    }));

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      void this.refreshPushIfStale()
        .catch(err => console.warn('MatrixInitializationService: push refresh failed (non-critical):', err));
    });
  }

  /** The chat was blocked during a call: the call is gone, show the admin's message. */
  private async showCallEndedByBlockAlert(): Promise<void> {
    const i18n = this.blockedAlertI18n;
    const alert = await this.alertController.create({
      header: i18n.title(),
      // escaped: the admin's message is free text and Ionic renders the alert message as HTML
      message: chatBlockedAlertMessage(this.chatStatus.message(), i18n.default(), i18n.callEnded()),
      buttons: [{ text: i18n.ok(), role: 'cancel' }],
    });
    await alert.present();
  }

  /** True when chat is blocked or switched off for the signed-in person (incoming call pushes are ignored then). */
  private isChatBlockedForMe(): boolean {
    return isChatUnavailable(this.chatGate());
  }

  /**
   * Mount the floating call window on a kiosk device, once, outside the router outlet, so an
   * auto-answered admin call is visible on top of the Logbuch without taking it over.
   * Non-kiosk users never get it — they answer calls in the chat view as before.
   */
  private mountKioskCallWindow(): void {
    if (this.kioskCallWindowMounted || !isKioskOnly(this.appStore.currentUser())) return;
    this.kioskCallWindowMounted = true;
    const ref = createComponent(KioskCallWindow, { environmentInjector: this.environmentInjector });
    this.appRef.attachView(ref.hostView);
    document.body.appendChild(ref.location.nativeElement);
  }

  /**
   * Initialize Matrix chat by getting credentials and starting the client.
   */
  private async initializeMatrix(): Promise<void> {
    try {
      // ARCH-1: single promise-cached path (fetch credentials via CF + start client),
      // shared with the chat component so the two never race to mint two Matrix tokens.
      // Idempotent — returns immediately if already initialized.
      await this.matrixService.ensureInitialized();

      // Blocked or switched off while credentials were in flight (the gate flipped after it
      // passed): the effect saw no running client then, so stop the fresh one here.
      if (this.chatGate() !== 'open') {
        await this.matrixService.disconnect();
        return;
      }

      console.log('MatrixInitializationService: Matrix client initialized successfully');

      this.mountKioskCallWindow();

      // The Matrix pusher (chat pushes) once Matrix is in use: on the first connect, and again
      // after an unblock. Registers once per token; a no-op before push is enabled on this device.
      await this.fcmService.ensureMatrixPusher();

    } catch (error) {
      if (error instanceof ChatBlockedError) {
        console.log('MatrixInitializationService: chat is blocked, Matrix not started');
        return;
      }
      console.error('MatrixInitializationService: Failed to initialize Matrix', error);
      // Don't throw - this is a background initialization, shouldn't break the app
    }
  }
}
