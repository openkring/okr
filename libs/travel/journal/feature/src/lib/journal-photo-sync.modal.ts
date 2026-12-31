import { Component, computed, inject } from '@angular/core';
import {
  IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonContent, IonItem, IonLabel, IonList, IonNote, IonRadio, IonRadioGroup,
  ModalController,
} from '@ionic/angular';

import { HeaderI18n, Header } from '@okr/shared-ui';
import { convertDateFormatToString, DateFormat, fill } from '@okr/shared-util-core';
import { JournalPeerStatus, JournalSyncStatus, JournalUsageService } from '@okr/travel-journal-data-access';
import { DayUsage, JOURNAL_PHOTO_MODES, JournalI18n, JournalPhotoMode, JournalSafety, usageDay, usageDays, usageTotal } from '@okr/travel-journal-util';

import { JournalStore } from './journal.store';

/** The label of a photo mode. */
export function photoModeLabel(i18n: JournalI18n, mode: JournalPhotoMode): string {
  return mode === 'uploadOnly' ? i18n.photo_mode_uploadOnly() : mode === 'paused' ? i18n.photo_mode_paused() : i18n.photo_mode_all();
}

function photoModeInfo(i18n: JournalI18n, mode: JournalPhotoMode): string {
  return mode === 'uploadOnly' ? i18n.photo_sync_upload_only_info() : mode === 'paused' ? i18n.photo_sync_paused_info() : i18n.photo_sync_all_info();
}

/** When the Firebase sync last ran, what is still waiting, or that the device is offline (spec 1.113 plan 4). */
export function syncStatusText(i18n: JournalI18n, status: JournalSyncStatus): string {
  if (status.state === 'syncing') return i18n.sync_running();
  if (status.state === 'offline') return i18n.sync_offline();
  if (status.state === 'error') return i18n.sync_error();
  if (status.pendingRecords > 0 || status.pendingPhotos > 0) {
    return fill(i18n.sync_pending(), { records: status.pendingRecords, photos: status.pendingPhotos });
  }
  if (status.lastSyncAt) {
    const at = new Date(status.lastSyncAt);
    return fill(i18n.sync_done(), { time: `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}` });
  }
  return i18n.sync_never();
}

/** The device-local time as a `DateFormat.DateTime` string (Date#toString starts with 'EEE MMM dd yyyy HH:mm:ss'). */
const localOf = (at: Date): string => at.toString().slice(0, 24);
const hhmm = (at: Date): string => convertDateFormatToString(localOf(at), DateFormat.DateTime, DateFormat.Time, false);
const dayOf = (at: Date): number => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();

/** «heute 21:40», «gestern 21:40», else «18.12. 21:40» (device time). */
export function exchangeTime(i18n: JournalI18n, atMs: number, nowMs: number): string {
  const at = new Date(atMs);
  const days = Math.round((dayOf(new Date(nowMs)) - dayOf(at)) / 86_400_000);
  if (days === 0) return fill(i18n.safety_today(), { time: hhmm(at) });
  if (days === 1) return fill(i18n.safety_yesterday(), { time: hhmm(at) });
  return `${convertDateFormatToString(localOf(at), DateFormat.DateTime, DateFormat.ViewDayMonth, false)} ${hhmm(at)}`;
}

/** The label of a safety state (spec 1.232 §5.1). */
export function safetyLabel(i18n: JournalI18n, safety: JournalSafety): string {
  return safety === 'local' ? i18n.safety_local() : safety === 'peer' ? i18n.safety_peer() : i18n.safety_server();
}

/**
 * The journal line (spec 1.232 §5.1–5.2): the journal's state — after 24 hours «only on this iPad» the gentle hint in
 * its place — then the last P2P exchange when there was one.
 */
export function journalLineParts(i18n: JournalI18n, line: {
  safety: JournalSafety | undefined; hintDue: boolean; lastExchange: { name: string; atMs: number } | undefined; nowMs: number;
}): string[] {
  if (!line.safety) return []; // not known yet: no line at all
  const parts = [line.hintDue ? i18n.safety_hint() : safetyLabel(i18n, line.safety)];
  if (line.lastExchange) {
    parts.push(fill(i18n.safety_last_exchange(), { name: line.lastExchange.name, time: exchangeTime(i18n, line.lastExchange.atMs, line.nowMs) }));
  }
  return parts;
}

/** «840 kB» below a megabyte, else «12.4 MB». */
export function sizeText(bytes: number): string {
  return bytes < 1_000_000 ? `${Math.round(bytes / 1000)} kB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
}

const minutesOf = (d: DayUsage): number => Math.round(d.onlineMs / 60_000);
const viewDay = (day: string): string => convertDateFormatToString(day, DateFormat.StoreDate, DateFormat.ViewDayMonth, false);

/** Today's three rows of the usage card (spec 1.232 §5.3, revised 2026-12-25): connected minutes, up and down. */
export function usageTodayRows(i18n: JournalI18n, d: DayUsage): { label: string; value: string; detail?: string }[] {
  const split = (b: DayUsage['up']) => fill(i18n.usage_split(), { photos: sizeText(b.photos), records: sizeText(b.records) });
  return [
    { label: i18n.usage_connected(), value: fill(i18n.usage_minutes(), { minutes: minutesOf(d) }) },
    { label: i18n.usage_up(), value: sizeText(d.up.photos + d.up.records), detail: split(d.up) },
    { label: i18n.usage_down(), value: sizeText(d.down.photos + d.down.records), detail: split(d.down) },
  ];
}

/** One line of an earlier day or of the total: «41 Min. · hoch 12.4 MB · runter 3.1 MB». */
export function usageDayText(i18n: JournalI18n, d: DayUsage): string {
  return fill(i18n.usage_day(), { minutes: minutesOf(d), up: sizeText(d.up.photos + d.up.records), down: sizeText(d.down.photos + d.down.records) });
}

/** Whether the other iPad is connected directly (P2P, plan 5); '' when there is nothing to say. */
export function peerStatusText(i18n: JournalI18n, peer: JournalPeerStatus | undefined): string {
  switch (peer?.state) {
    case 'connected':
      return peer.received > 0
        ? fill(i18n.peer_connected_received(), { names: peer.peers.join(', '), count: peer.received })
        : fill(i18n.peer_connected(), { names: peer.peers.join(', ') });
    case 'searching':
      return i18n.peer_searching();
    case 'noSecret':
      return i18n.peer_no_secret();
    default:
      return '';
  }
}

/**
 * «Fotos synchronisieren» (spec 1.126 §3): the three photo modes, each explained in one sentence, and the
 * current sync state. A mode applies on tap, as the old sheet did — there is nothing to confirm.
 * Spec 1.232 §5.1–5.3: the journal's state, the pages only on this iPad, the refused records and the internet use per day.
 */
@Component({
  selector: 'okr-journal-photo-sync-modal',
  imports: [Header, IonContent, IonList, IonRadioGroup, IonRadio, IonItem, IonLabel, IonNote, IonCard, IonCardHeader, IonCardTitle, IonCardContent, IonButton],
  styles: [`
    ion-label p { white-space: normal; }
    .peer.connected { color: var(--ion-color-success); }
    .safety.local::before { content: ''; display: inline-block; width: 8px; height: 8px; margin-right: 6px; border-radius: 50%;
      background: var(--ion-color-warning); }
    .safety.server { color: var(--ion-color-success); }
    .usage-note { font-size: 0.8rem; color: var(--ion-color-medium); }
  `],
  template: `
    <okr-header [i18n]="headerI18n()" [isModal]="true" />
    <ion-content class="ion-padding">
      <ion-list>
        <ion-radio-group [value]="store.photoMode()" (ionChange)="setMode($event.detail.value)">
          @for (mode of modes; track mode) {
            <ion-item>
              <ion-radio [value]="mode" labelPlacement="end" justify="start">
                <ion-label>
                  <h2>{{ label(mode) }}</h2>
                  <p>{{ info(mode) }}</p>
                </ion-label>
              </ion-radio>
            </ion-item>
          }
        </ion-radio-group>
      </ion-list>
      <ion-card>
        <ion-card-header><ion-card-title>{{ i18n.photo_sync_state_title() }}</ion-card-title></ion-card-header>
        <ion-card-content>
          @if (journalLine(); as journalLine) {
            <p class="safety" [class.local]="store.journalSafety() === 'local'" [class.server]="store.journalSafety() === 'server'">{{ journalLine }}</p>
          }
          <p>{{ statusText() }}</p>
          @if (store.draftPhotosWait()) {
            <p>{{ i18n.photos_drafts_wait() }}</p>
          }
          @if (store.syncStatus().skippedRecords > 0) {
            <p>{{ skippedText() }}</p>
          }
          @if (videoText(); as videoText) {
            <p>{{ videoText }}</p>
          }
          @if (peerText(); as peerText) {
            <ion-note class="peer" [class.connected]="store.peerStatus()?.state === 'connected'">{{ peerText }}</ion-note>
          }
          <ion-button expand="block" fill="outline" (click)="store.syncNow()">{{ i18n.sync_now() }}</ion-button>
        </ion-card-content>
      </ion-card>
      @if (store.localPages().length > 0) {
        <ion-card>
          <ion-card-header><ion-card-title>{{ i18n.safety_local_pages() }}</ion-card-title></ion-card-header>
          <ion-card-content>
            <ion-list lines="none">
              @for (page of store.localPages(); track page.key) {
                <ion-item><ion-label class="safety local">{{ page.title || i18n.untitled() }}
                  @if (manyJournals()) { <p>{{ page.journalTitle || i18n.untitled() }}</p> }
                </ion-label></ion-item>
              }
            </ion-list>
          </ion-card-content>
        </ion-card>
      }
      <ion-card>
        <ion-card-header><ion-card-title>{{ i18n.usage_title() }}</ion-card-title></ion-card-header>
        <ion-card-content>
          <ion-list lines="none">
            <ion-item><ion-label><strong>{{ i18n.usage_today() }}</strong></ion-label></ion-item>
            @for (row of todayRows(); track row.label) {
              <ion-item>
                <ion-label>{{ row.label }} @if (row.detail) { <p>{{ row.detail }}</p> }</ion-label>
                <ion-note slot="end">{{ row.value }}</ion-note>
              </ion-item>
            }
            @for (day of earlierDays(); track day.day) {
              <ion-item><ion-label>{{ day.label }}</ion-label><ion-note slot="end">{{ day.text }}</ion-note></ion-item>
            }
            @if (totalLine(); as total) {
              <ion-item><ion-label><strong>{{ total.label }}</strong></ion-label><ion-note slot="end">{{ total.text }}</ion-note></ion-item>
            }
          </ion-list>
          <p class="usage-note">{{ i18n.usage_note() }}</p>
        </ion-card-content>
      </ion-card>
    </ion-content>
  `,
})
export class JournalPhotoSyncModal {
  protected readonly store = inject(JournalStore);
  protected readonly i18n = this.store.i18n;
  protected readonly modes = JOURNAL_PHOTO_MODES;

  protected readonly headerI18n = computed<HeaderI18n>(() => ({ title: this.i18n.photo_sync_title() }));
  protected readonly statusText = computed(() => syncStatusText(this.i18n, this.store.syncStatus()));
  protected readonly videoText = computed(() => {
    const status = this.store.syncStatus();
    return status.pendingVideos > 0
      ? fill(this.i18n.sync_pending_videos(), { count: status.pendingVideos, mb: (status.pendingVideoBytes / 1_000_000).toFixed(1) })
      : '';
  });
  protected readonly peerText = computed(() => peerStatusText(this.i18n, this.store.peerStatus()));
  protected readonly journalLine = computed(() => journalLineParts(this.i18n, {
    safety: this.store.journalSafety(), hintDue: this.store.localHintDue(), lastExchange: this.store.peerService.lastExchange(),
    nowMs: Math.max(this.store.safetyAt(), this.store.lockClock()),
  }).join(' · '));
  protected readonly skippedText = computed(() => fill(this.i18n.safety_skipped(), { count: this.store.syncStatus().skippedRecords }));
  protected readonly manyJournals = computed(() => new Set(this.store.localPages().map((p) => p.journalKey)).size > 1);
  private readonly usage = inject(JournalUsageService);
  // the day is read when the log changes; a dialog left open past midnight shows yesterday until the next count
  protected readonly todayRows = computed(() => {
    const today = usageDay(Date.now());
    return usageTodayRows(this.i18n, this.usage.log()[today] ?? { day: today, up: { records: 0, photos: 0 }, down: { records: 0, photos: 0 }, onlineMs: 0 });
  });
  protected readonly earlierDays = computed(() =>
    usageDays(this.usage.log(), usageDay(Date.now())).map((d) => ({ day: d.day, label: viewDay(d.day), text: usageDayText(this.i18n, d) })));
  protected readonly totalLine = computed(() => {
    const total = usageTotal(this.usage.log());
    return total.day ? { label: fill(this.i18n.usage_total(), { date: viewDay(total.day) }), text: usageDayText(this.i18n, total) } : undefined;
  });

  public constructor() {
    void this.usage.load();
  }

  protected label(mode: JournalPhotoMode): string {
    return photoModeLabel(this.i18n, mode);
  }

  protected info(mode: JournalPhotoMode): string {
    return photoModeInfo(this.i18n, mode);
  }

  protected setMode(mode: JournalPhotoMode): void {
    if (mode !== this.store.photoMode()) void this.store.setPhotoMode(mode);
  }
}

/** Opens «Fotos synchronisieren»; the modal reads the store live, so the state refreshes while it is open. */
export async function openPhotoSyncModal(modalController: ModalController): Promise<void> {
  const modal = await modalController.create({ component: JournalPhotoSyncModal });
  await modal.present();
}
