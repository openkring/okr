import { Injectable, inject } from '@angular/core';
import { AlertController, ModalController, ToastController } from '@ionic/angular';
import { addBreadcrumb, captureMessage } from '@sentry/angular';
import { disableNetwork, doc, enableNetwork, getDocFromServer } from 'firebase/firestore';
import { firstValueFrom } from 'rxjs';

import { ENV, FIRESTORE, ensureAppCheckToken } from '@okr/shared-config';
import { I18nService } from '@okr/shared-i18n';
import { AppConfigCollection } from '@okr/shared-models';

import { OfflineNoticeService } from './offline-notice.service';
import { type HealthProbeOutcome, isStuck, sleptDuringCheck, stuckAction } from './wake-watchdog.util';

const PFX = '@shared/feature.';

/** A gap between two heartbeats longer than this means the device slept (or the app was frozen). */
const WAKE_GAP_MS = 5 * 60_000;
const HEARTBEAT_MS = 20_000;
/** How long to wait for the network after a wake before giving up until the next trigger. */
const NETWORK_WAIT_MS = 3 * 60_000;
const PROBE_INTERVAL_MS = 5_000;
const PROBE_TIMEOUT_MS = 5_000;
const HEALTH_TIMEOUT_MS = 10_000;
/**
 * How long Firestore may take to reconnect after the network is back before the first health read
 * counts. Right after an `online` event Firestore still reports itself offline and rejects a server
 * read at once with `unavailable`, although it reconnects within seconds on its own (BKA-4: a
 * flapping network, reloaded 0.5 s after the probe answered). A frozen stack stays stuck past this.
 */
const SETTLE_MS = 30_000;
/** A health check's waits add up to about 70 s; one that takes longer than this was interrupted by sleep. */
const CHECK_BUDGET_MS = 120_000;
/** Never auto-reload twice within this window — a reload that does not heal must not loop. */
const RELOAD_GUARD_MS = 5 * 60_000;
const RELOAD_GUARD_KEY = 'okr.wakeWatchdog.lastReload';

/**
 * Heals the app after the device slept (spec: the 2026-10-06 investigation in the `offline` skill).
 *
 * Observed live on macOS (PWA and browser tab alike): after a long sleep — especially one that
 * crosses a network change — the page does not recover on its own. Firestore, Firebase Auth and
 * Matrix stop logging entirely (no retries, no new errors), the offline toast stays, pages render
 * as 404 and the menu spins. A manual reload always heals it. Because Matrix is frozen as well,
 * the stuck layer sits below Firestore, so nudging one SDK is not enough.
 *
 * After a wake (heartbeat gap, or visibility/online/focus after a long pause) this service:
 * 1. waits until the network is really reachable — a same-origin request that bypasses the
 *    Angular service worker (`ngsw-bypass`), independent of `navigator.onLine`;
 * 2. asks Firestore for one document from the server (bounded), repeating for up to SETTLE_MS so
 *    Firestore can reconnect on its own; if that fails it resets the Firestore network once and
 *    asks again;
 * 3. if the app is still stuck, reloads it — or, with a modal open (possible unsaved input),
 *    offers the reload in a toast instead. A page whose Firestore never reached the server since it
 *    loaded is left alone: nothing froze during the sleep, and a reload only repeats the failed
 *    cold start (SC7-4). Until the first healthy read, each heartbeat tries one (a single doc read).
 *
 * Started once from AppStore's onInit (browser only).
 */
@Injectable({ providedIn: 'root' })
export class WakeWatchdogService {
  private readonly firestore = inject(FIRESTORE);
  private readonly env = inject(ENV);
  private readonly offlineNotice = inject(OfflineNoticeService);
  private readonly modalController = inject(ModalController);
  private readonly alertController = inject(AlertController);
  private readonly toastController = inject(ToastController);
  private readonly i18nService = inject(I18nService);

  private lastAlive = Date.now();
  /** Set by a detected wake; stays set until a check succeeded, so the next trigger retries. */
  private wakePending = false;
  /** The gap that detected the pending wake — the trigger that starts recovery may report ~0. */
  private wakeGapMs = 0;
  /** True once a health read reached the server since this page loaded. */
  private everHealthy = false;
  private baselineRunning = false;
  private running = false;
  private started = false;

  public start(): void {
    if (this.started || typeof window === 'undefined') return;
    this.started = true;
    void this.checkBaseline();
    setInterval(() => this.onTrigger('heartbeat'), HEARTBEAT_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.onTrigger('visible');
    });
    window.addEventListener('online', () => this.onTrigger('online'));
    window.addEventListener('focus', () => this.onTrigger('focus'));
    window.addEventListener('pageshow', () => this.onTrigger('pageshow'));
  }

  private onTrigger(source: string): void {
    const now = Date.now();
    const gapMs = now - this.lastAlive;
    this.lastAlive = now;
    if (gapMs >= WAKE_GAP_MS) {
      this.wakePending = true;
      this.wakeGapMs = gapMs;
    }
    if (document.visibilityState !== 'visible') return;
    if (this.wakePending) {
      if (!this.running) void this.recover(source, this.wakeGapMs);
      return;
    }
    if (!this.everHealthy && source === 'heartbeat') void this.checkBaseline();
  }

  /** One health read, until the first one succeeds: proves the page was healthy before any wake. */
  private async checkBaseline(): Promise<void> {
    if (this.everHealthy || this.baselineRunning) return;
    this.baselineRunning = true;
    try {
      await this.firestoreHealthy();
    } finally {
      this.baselineRunning = false;
    }
  }

  private async recover(source: string, gapMs: number): Promise<void> {
    this.running = true;
    try {
      if (!await this.waitForNetwork()) return;   // still really offline: the next trigger retries
      this.offlineNotice.sync();

      const checkStartedAt = Date.now();
      if (await this.firestoreHealthyWithin(SETTLE_MS)) {
        this.wakePending = false;
        return;
      }
      // One cheap repair before the big hammer: restart Firestore's streams and backoff.
      await withTimeout(disableNetwork(this.firestore).then(() => enableNetwork(this.firestore)), HEALTH_TIMEOUT_MS);
      if (await this.firestoreHealthy()) {
        this.wakePending = false;
        return;
      }
      // Slept during the check: its verdict is void, and wakePending makes the next heartbeat redo it.
      if (sleptDuringCheck(checkStartedAt, Date.now(), CHECK_BUDGET_MS)) return;
      await this.reload(source, gapMs);
    } finally {
      this.running = false;
      this.lastAlive = Date.now();
    }
  }

  /** Probe until the origin answers (any HTTP status counts) or NETWORK_WAIT_MS has passed. */
  private async waitForNetwork(): Promise<boolean> {
    const deadline = Date.now() + NETWORK_WAIT_MS;
    while (Date.now() < deadline) {
      if (await this.probe()) return true;
      await new Promise(resolve => setTimeout(resolve, PROBE_INTERVAL_MS));
    }
    return false;
  }

  private async probe(): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
    try {
      // ngsw-bypass: the Angular service worker must not answer (it fakes a 504 when offline,
      // and it is a suspect in the hang itself). Any response proves the network is up.
      await fetch(`/ngsw.json?ngsw-bypass=true&wake=${Date.now()}`, { cache: 'no-store', signal: controller.signal });
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Repeat the health read every PROBE_INTERVAL_MS until one succeeds or `windowMs` has passed. */
  private async firestoreHealthyWithin(windowMs: number): Promise<boolean> {
    const deadline = Date.now() + windowMs;
    for (;;) {
      if (await this.firestoreHealthy()) return true;
      if (Date.now() >= deadline) return false;
      await new Promise(resolve => setTimeout(resolve, PROBE_INTERVAL_MS));
    }
  }

  /**
   * One bounded server read of this tenant's app-config: exercises App Check, auth and the stream.
   * A refusal from the server (e.g. App Check denied) counts as healthy — the stack answered, and a
   * reload would not change the answer (SCS-CS).
   */
  private async firestoreHealthy(): Promise<boolean> {
    await ensureAppCheckToken(PROBE_TIMEOUT_MS);
    const read = getDocFromServer(doc(this.firestore, AppConfigCollection, this.env.tenantId))
      .then((): HealthProbeOutcome => ({ kind: 'ok' }), (error: unknown): HealthProbeOutcome => ({ kind: 'error', error }));
    const timeout = new Promise<HealthProbeOutcome>(resolve => setTimeout(() => resolve({ kind: 'timeout' }), HEALTH_TIMEOUT_MS));
    const healthy = !isStuck(await Promise.race([read, timeout]));
    if (healthy) this.everHealthy = true;
    return healthy;
  }

  private async reload(source: string, gapMs: number): Promise<void> {
    const gapMinutes = Math.round(gapMs / 60_000);
    const context = { tags: { wakeSource: source }, extra: { gapMinutes } };
    const action = stuckAction({
      everHealthy: this.everHealthy,
      overlayOpen: await this.hasOpenOverlay(),
      reloadedRecently: Date.now() - readLastReload() < RELOAD_GUARD_MS,
    });
    switch (action) {
      case 'skip':
        // Not a wake problem: the page never worked. Stop re-checking until the next real wake.
        this.wakePending = false;
        addBreadcrumb({
          category: 'wake-watchdog', level: 'warning',
          message: 'stuck after wake, but never healthy since load — not reloading',
          data: { wakeSource: source, gapMinutes },
        });
        return;
      case 'offer-overlay':
        captureMessage('WakeWatchdog: app stuck after wake, overlay open — offering reload', { level: 'warning', ...context });
        await this.offerReload();
        return;
      case 'offer-guard':
        captureMessage('WakeWatchdog: app stuck after wake, reload guard active — offering reload', { level: 'warning', ...context });
        await this.offerReload();
        return;
      case 'reload':
        captureMessage('WakeWatchdog: app stuck after wake — reloading', { level: 'warning', ...context });
        writeLastReload(Date.now());
        window.location.reload();
        return;
    }
  }

  private async hasOpenOverlay(): Promise<boolean> {
    const [modal, alert] = await Promise.all([this.modalController.getTop(), this.alertController.getTop()]);
    return !!modal || !!alert;
  }

  private async offerReload(): Promise<void> {
    const [message, button] = await Promise.all([
      firstValueFrom(this.i18nService.translate(PFX + 'offline.stuck')),
      firstValueFrom(this.i18nService.translate(PFX + 'offline.reload')),
    ]);
    const toast = await this.toastController.create({
      message,
      position: 'bottom',
      color: 'dark',
      buttons: [{ text: button, handler: () => { writeLastReload(Date.now()); window.location.reload(); } }],
    });
    await toast.present();
  }
}

/** Resolve to the promise's value, or to false when it rejects or takes longer than `ms`. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | false> {
  return Promise.race([
    promise.catch(() => false as const),
    new Promise<false>(resolve => setTimeout(() => resolve(false), ms)),
  ]);
}

function readLastReload(): number {
  try {
    return Number(sessionStorage.getItem(RELOAD_GUARD_KEY)) || 0;
  } catch {
    return 0;
  }
}

function writeLastReload(value: number): void {
  try {
    sessionStorage.setItem(RELOAD_GUARD_KEY, String(value));
  } catch {
    /* no sessionStorage: the guard is best-effort */
  }
}
