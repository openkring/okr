import { DestroyRef, Injectable, Injector, effect, inject } from '@angular/core';
import { Geolocation } from '@capacitor/geolocation';

import { DEFAULT_DIARY_TIMEZONE, DiaryPositionReading, MAX_DIARY_READINGS, diaryAutomationOf, openDiaryPositionSlot } from '@okr/content-diary-util';
import { PlaceIndexService } from '@okr/location-data-access';
import { APP_STORE_MIN } from '@okr/shared-data-access';
import { DiaryAutomation, DiarySourceModel } from '@okr/shared-models';
import { readOfflineSnapshot, writeOfflineSnapshot } from '@okr/shared-util-core';

import { DiaryPositionService } from './diary-position.service';
import { DiarySourcesService } from './diary-sources.service';

/** What the phone keeps per owner: the last known settings (offline start), the slot it served, the unsent readings. */
interface DiaryAutomationState {
  automation?: DiaryAutomation;
  lastSlot?: string;
  queue: DiaryPositionReading[];
}

/** Below `user.`, the snapshots that AuthService removes at logout: the queue holds positions. */
const STORAGE_PREFIX = 'user.diary-automation.';
/** A cold GPS start without network assistance takes a while. */
const GPS_TIMEOUT_MS = 60_000;
/** A worse fix (an IP or cell estimate) could name the wrong place; the next opening tries again. */
const MAX_ACCURACY_M = 5_000;
/** The settings read gives up after this long and the stored copy is used. */
const READ_TIMEOUT_MS = 10_000;
/** Going back and forth between apps does not read the settings every time. */
const SETTINGS_TTL_MS = 10 * 60_000;
/** Answers that will not change by sending the same readings again. */
const FINAL_ERRORS = ['functions/invalid-argument', 'functions/failed-precondition', 'functions/permission-denied'];

export function deviceTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_DIARY_TIMEZONE;
}

/**
 * Adds the nearest place to the diary, morning and evening (spec 1.245). An app cannot wake up by itself to read the
 * position, so the first opening after each time does it. The reading is queued on the phone and sent once there is a
 * connection; the server finds the place. Also keeps the time zone of the settings in step with the phone.
 */
@Injectable({ providedIn: 'root' })
export class DiaryAutomationService {
  private readonly appStore = inject(APP_STORE_MIN);
  private readonly sourcesService = inject(DiarySourcesService);
  private readonly positionService = inject(DiaryPositionService);
  private readonly placeIndex = inject(PlaceIndexService);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);

  private started = false;
  private running: Promise<void> | undefined;
  private rerun = false;
  private settingsReadAt = 0;

  /** Runs once per sign-in, whenever the app comes back to the front, and when the connection returns. */
  public start(): void {
    if (this.started) return;
    this.started = true;
    effect(() => { if (this.signedInUid()) void this.run(); }, { injector: this.injector });
    const onVisible = () => { if (document.visibilityState === 'visible') void this.run(); };
    const onOnline = () => void this.run();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    this.destroyRef.onDestroy(() => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    });
  }

  /** The owner just saved new settings: use them now, which also brings up the location permission question. */
  public applySettings(uid: string, automation: DiaryAutomation): void {
    this.writeState(uid, { ...this.readState(uid), automation });
    this.settingsReadAt = Date.now();
    void this.run();
  }

  /** One pass at a time; a call during a pass leads to one more afterwards. Never rejects. */
  public run(): Promise<void> {
    if (this.running) { this.rerun = true; return this.running; }
    this.running = this.pass()
      .catch((e: unknown) => console.warn('DiaryAutomationService: pass failed', e))
      .finally(() => {
        this.running = undefined;
        if (this.rerun) { this.rerun = false; void this.run(); }
      });
    return this.running;
  }

  private signedInUid(): string {
    // not `currentUser`: its document may be missing offline, and the settings doc belongs to the uid alone
    return this.appStore.fbUser()?.uid ?? '';
  }

  private async pass(): Promise<void> {
    const uid = this.signedInUid();
    if (!uid) return;
    await this.refreshSettings(uid);
    const { automation, lastSlot } = this.readState(uid);
    if (!automation?.addLocation) {
      if (this.readState(uid).queue.length > 0) this.writeState(uid, { ...this.readState(uid), queue: [] });
      return;
    }
    const slot = openDiaryPositionSlot({ ...automation, timezone: deviceTimezone() }, new Date());
    if (slot && slot.id !== lastSlot) {
      const position = await this.readPosition();
      if (this.signedInUid() !== uid) return;
      if (position) {
        const state = this.readState(uid);
        this.writeState(uid, { ...state, lastSlot: slot.id, queue: [...state.queue, { date: slot.date, ...position }] });
      }
    }
    await this.flush(uid);
  }

  /** Reads the owner's settings from the server; without an answer the copy on the phone stays in use. */
  private async refreshSettings(uid: string): Promise<void> {
    if (Date.now() - this.settingsReadAt < SETTINGS_TTL_MS && this.readState(uid).automation) return;
    let source: DiarySourceModel | undefined;
    try {
      source = await withTimeout(this.sourcesService.read(uid), READ_TIMEOUT_MS);
    } catch {
      return;   // offline
    }
    this.settingsReadAt = Date.now();
    const automation = diaryAutomationOf(source);
    const timezone = deviceTimezone();
    if (source && (automation.createEntry || automation.addLocation) && automation.timezone !== timezone) {
      automation.timezone = timezone;
      await this.sourcesService.save({ ...source, automation });
    }
    this.writeState(uid, { ...this.readState(uid), automation });
  }

  /** undefined = no permission, no fix in time, or too vague: the slot stays open. */
  private async readPosition(): Promise<{ latitude: number; longitude: number } | undefined> {
    try {
      const { coords } = await Geolocation.getCurrentPosition({ enableHighAccuracy: true, timeout: GPS_TIMEOUT_MS, maximumAge: SETTINGS_TTL_MS });
      return coords.accuracy <= MAX_ACCURACY_M ? { latitude: coords.latitude, longitude: coords.longitude } : undefined;
    } catch (e) {
      console.warn('DiaryAutomationService: no position', e);
      return undefined;
    }
  }

  private async flush(uid: string): Promise<void> {
    const batch = this.readState(uid).queue.slice(0, MAX_DIARY_READINGS);
    if (batch.length === 0 || !navigator.onLine) return;
    const readings = await Promise.all(batch.map(async (r) => {
      const placeKey = (await this.placeIndex.nearestTown(r.latitude, r.longitude))?.k;
      return placeKey ? { ...r, placeKey } : r;
    }));
    try {
      await this.positionService.record(readings);
    } catch (e) {
      const code = (e as { code?: string }).code ?? '';
      console.warn('DiaryAutomationService: positions not sent', code);
      if (!FINAL_ERRORS.includes(code)) return;   // kept for the next opening
    }
    // only this pass appends to the queue, and passes never overlap: the batch is still its head
    const state = this.readState(uid);
    this.writeState(uid, { ...state, queue: state.queue.slice(batch.length) });
    if (state.queue.length > batch.length) this.rerun = true;
  }

  private readState(uid: string): DiaryAutomationState {
    const state = readOfflineSnapshot<Partial<DiaryAutomationState>>(STORAGE_PREFIX + uid);
    return { ...state, queue: Array.isArray(state?.queue) ? state.queue : [] };
  }

  /** A pass that was still running at logout must not bring back what the logout removed. */
  private writeState(uid: string, state: DiaryAutomationState): void {
    if (this.signedInUid() === uid) writeOfflineSnapshot(STORAGE_PREFIX + uid, state);
  }
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}
